'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('./showoff.js'), 'utf8');
function section(first, next) {
    return source.slice(source.indexOf('        function ' + first), source.indexOf('        function ' + next));
}

function fixture() {
    const node = {};
    let attached = true, active = true;
    const toggles = [], menus = [], played = [];
    const row = {0: node, data: () => ({title:'Серия 4',items:() => [{title:'Действие',run(){ played.push('context'); }}]}),
        addClass(){return this;}, attr(){return this;}, removeClass(){return this;}, removeAttr(){return this;}};
    const $ = Object.assign(() => row, {contains: (_, el) => attached && el === node});
    const scope = {
        $, lastFocus: node, filterReturn: 'showoff-filter-head', series:false,
        availableSeasons:()=>[], preferredSource:()=> 'all', preferredQuality:()=> 'auto',
        sourceName:()=> 'Все источники', qualityName:()=> 'Авто',
        current:()=>active, cancelQuality(){}, scroll:{render:()=>[{}]},
        Lampa:{Controller:{toggle:n=>toggles.push(n),enabled:()=>({name:'content'})},Noty:{show(){}}},
        showSideMenu:m=>menus.push(m), request(_url, _params, done){scope.resolve = done; return {always(){}};},
        setPreferredQuality:q=>played.push(q), play:()=>played.push('play')
    };
    vm.runInNewContext(section('closeFilterMenu','showSideMenu') + section('resultStillVisible','showSeasonChoice') +
        section('showChoices','videoRow'), scope);
    const episode = {source:{id:'rutube'},video:{id:'ep4'},item:row};
    return {scope,toggles,menus,played,detach:()=>{attached=false;},leave:()=>{active=false;},
        openQuality(){scope.chooseQuality(episode,row);scope.resolve({qualities:[720]});}};
}

test('a replaced result cannot contribute actions to the shared panel', () => {
    const f=fixture();
    f.scope.showFilterMenu();
    assert.equal(f.menus[0].items.at(-1).title,'Действие');
    f.detach();
    f.menus[0].onSelect(f.menus[0].items.at(-1));
    assert.deepEqual(f.played,[]);
    f.scope.showFilterMenu();
    assert.equal(f.menus.at(-1).items.length,2);
});

test('back from per-video quality goes to Parameters before returning to the original control', () => {
    const f=fixture();
    f.openQuality();
    assert.equal(f.menus[0].title,'Качество видео');
    f.menus[0].onBack();
    assert.equal(f.menus[1].title,'Параметры Showoff');
    f.menus[1].onBack();
    assert.deepEqual(f.toggles,['showoff-filter-head']);
});

test('choosing quality still plays the selected video, only while the result is present', () => {
    const f=fixture();
    f.openQuality();
    f.menus[0].onSelect(f.menus[0].items[1]);
    assert.deepEqual(f.played,['720','play']);
    const g=fixture();
    g.openQuality();
    g.detach();
    g.menus[0].onSelect(g.menus[0].items[1]);
    assert.deepEqual(g.played,[]);
    assert.equal(g.menus.at(-1).title,'Параметры Showoff');
});
