'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {test}=require('node:test');
const vm=require('node:vm');
const source=fs.readFileSync(require.resolve('./showoff.js'),'utf8').replace('    if (window.appready) install();',
    '    window.resumeCardTest = cardResumePoint;\n    if (window.appready) install();');
const base={season:2,episode:4,id:'a',source:'rutube',title:'Северный архив S02E04'};
const movie={id:123,name:'Северный архив',media_type:'tv',episode_run_time:[45]};
const key=JSON.stringify(['tmdb','123']);
function fixture() {
    const state={showoff_resume:{[key]:base}};
    const window={};
    const Lampa={Listener:{follow(){}},Storage:{get:(k,d)=>state[k]||d}};
    vm.runInNewContext(source,{window,Lampa,$:{trim:s=>String(s).trim()}});
    return {state, point:window.resumeCardTest};
}
test('card label appears only for the current profile’s unfinished exact episode',()=>{
    const f=fixture();
    assert.equal(JSON.stringify(f.point(movie)),JSON.stringify({season:2,episode:4}));
    f.state.account={profile:{id:'b'}};
    assert.equal(f.point(movie),null);
    f.state.showoff_resume_b={[key]:base};
    assert.equal(f.point(movie).episode,4);
    f.state.showoff_watched_b={[JSON.stringify([['tmdb',123],2,4])]:true};
    assert.equal(f.point(movie),null);
});
test('normal source action remains for movies, browsing-only, packs and filtered sources',()=>{
    const f=fixture();
    assert.equal(f.point({...movie,media_type:'movie'}),null);
    for(const entry of [{...base,id:''},{...base,episode:0},{...base,title:'Северный архив S02E04 / S02E05'},
        {...base,title:'Северный архив S02E05'},{...base,title:'Другой сериал S02E04'}]){
        f.state.showoff_resume={[key]:entry};
        assert.equal(f.point(movie),null,JSON.stringify(entry));
    }
    f.state.showoff_resume={[key]:base};
    f.state.showoff_preferred_source='vk';
    assert.equal(f.point(movie),null);
    f.state.showoff_preferred_source='lost';
    assert.equal(f.point(movie).episode,4);
});
