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
