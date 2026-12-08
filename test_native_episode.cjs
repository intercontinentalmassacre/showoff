'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('./showoff.js'), 'utf8');
const testable = source.replace("    if (window.appready) install();", "    window.testNative = {bindNativeEpisode: bindNativeEpisode, matchesExactEpisode: matchesExactEpisode};\n    if (window.appready) install();");

function fixture(overrides={}) {
    const activity={component:'episodes',source:'tmdb'};
    const movie={id:123,name:'Сериал',source:'tmdb',media_type:'tv',...(overrides.movie||{})};
    let active=activity, registered=true, native=0;
    const pushes=[];
    const handlers={};
    const window={lampa_settings:{}};
    const Lampa={
        Listener:{follow(){}},
        Activity:{active:()=>active, push:value=>pushes.push(value)},
        Component:{get:()=>registered}
    };
    vm.runInNewContext(testable,{window,Lampa,$:{trim:value=>String(value).trim()}});
    const item={
        data:{season_number:2,episode_number:4,air_date:'2021-01-02',params:{onEnter(){native++;}},...(overrides.episode||{})},
        render(){return {addEventListener:(event,handler)=>handlers[event]=handler};}
    };
    return {window,activity,movie,item,handlers,pushes,native:()=>native,disable:()=>registered=false,
        back:()=>active=null,bind:()=>window.testNative.bindNativeEpisode(item,movie,activity)};
}

test('native OK passes exact season+episode; long OK keeps the native menu', () => {
    const f=fixture();
    f.bind();
    f.bind();
    f.item.data.params.onEnter(f.item);
    const result=f.pushes[0];
    assert.equal(result.component,'showoff');
    assert.equal(result.season,2);
    assert.equal(result.episode,4);
    assert.equal(result.showoffNativeEpisode,true);
    assert.equal(result.search,'Сериал 2 сезон 4 серия');
    f.handlers['hover:long']();
    assert.equal(f.pushes.length,1);
    assert.equal(f.native(),1);
});

test('native behavior is preserved for invalid numbers, future episodes and adult titles', () => {
    for(const override of [{episode:{season_number:0}}, {episode:{episode_number:NaN}}, {episode:{air_date:'2099-01-01'}},
        {episode:{comeing:true}}, {movie:{adult:true}}]){
        const f=fixture(override);
        f.bind();
        f.item.data.params.onEnter(f.item);
        assert.equal(f.native(),1);
        assert.equal(f.pushes.length,0);
        assert.equal(f.handlers['hover:long'],undefined);
    }
});

test('native OK remains available if read only, Showoff removed, or the activity has changed', () => {
    for (const disable of [f=>f.window.lampa_settings.read_only=true,f=>f.disable(),f=>f.back()]){
        const f=fixture();
        f.bind();
        disable(f);
        f.item.data.params.onEnter(f.item);
        assert.equal(f.native(),1);
        assert.equal(f.pushes.length,0);
    }
});

test('exact results exclude another episode, another season, packs, snippets, and unverified season', () => {
    const f=fixture();
    const matches=f.window.testNative.matchesExactEpisode;
    const full={title:'Сериал',season:2,episode:4,duration:2800};
    assert.equal(matches(full,2,4,2700),true);
    for(const video of [{...full,season:1},{...full,episode:5},{...full,season:null},
        {...full,episodeEnd:5},{...full,duration:40},{...full,title:'Сериал 2 сезон 4 серия | часть 1',duration:1400}]){
        assert.equal(matches(video,2,4,2700),false,JSON.stringify(video));
    }
});

test('exact results reject conflicting title markers even with matching provider metadata', () => {
    const matches=fixture().window.testNative.matchesExactEpisode;
    for (const [suffix, expected] of [
        ['S02E04 — 1080p',true], ['S02E04 / S02E04',true], ['2x04 / 2x04',true],
        ['S02E04: Апартаменты 505',true], ['2 сезон 4 серия',true], ['',true],
        ['S02E04-S02E05',false], ['S02E04 / S02E05',false], ['S02E04 & S02E05',false],
        ['S02E04 / S03E04',false], ['S02E04 / 2x05',false], ['2x04 / 2x05',false],
        ['2 сезон 5 серия',false], ['3 сезон 4 серия',false],
        ['2 сезон 4-5 серии',false], ['2 сезон 5-6 серии',false],
    ]) {
        for (const metadata of [{season:2,episode:4}, ...(suffix ? [{}] : [])]) {
            assert.equal(matches({title:'Сериал '+suffix,duration:2800,...metadata},2,4,2700),
                expected, JSON.stringify({suffix,metadata}));
        }
    }
});

test('native exact search tries the alternate title when primary returns only a pack', () => {
    const match=fixture().window.testNative.matchesExactEpisode;
    const search=source.slice(source.indexOf('        function searchByTitle('),
        source.indexOf('        function availableSeasons('));
    const pack={id:'pack',title:'Сериал S02E04 / S02E05',duration:5600};
    const single={id:'single',title:'Show S02E04',duration:2800};
    const calls=[];
    const searchByTitle=vm.runInNewContext(search+'; searchByTitle;', {
        matchesExactEpisode:match, episodeShortLimit:2700, searchTitle:'Сериал', alternateTitle:'Show',
        listSearch(_source, query, callback) {
            calls.push(query);
            callback(null, calls.length===1 ? [pack] : [single]);
        }
    });
    let results;
    searchByTitle({id:'rutube'},2,4,(error,items)=>{
        assert.equal(error,null);
        results=Array.from(items).filter(video=>match(video,2,4,2700));
    });
    assert.deepEqual(calls,['Сериал 2 сезон 4 серия','Show 2 сезон 4 серия']);
    assert.deepEqual(results,[single]);
});
