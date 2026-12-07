'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('./showoff.js'), 'utf8');
const choice = source.slice(source.indexOf('    function nextUnwatchedEpisode('), source.indexOf('    function observePlayback('));
const selection = source.slice(source.indexOf('        function resumeAfterWatched('), source.indexOf('        function startResume('));
const nextUnwatched = vm.runInNewContext(choice + '\nnextUnwatchedEpisode');
const previous = {season:1, episode:2, source:'rutube', id:'saved'};
const sources = [{id:'rutube'}, {id:'vk'}];

function video(season, number, id, source = 'rutube') {
    return {season, number, video:{id}, source:{id:source}};
}

test('resume orders valid episodes across providers and skips watched copies and the previous upload', () => {
    const alreadyWatched = new Set(['1:3', '2:1']);
    const videos = [video(2, 1, 'watched'), video(1, 5, 'fifth'), video(1, 2, 'duplicate', 'vk'),
        video(1, 3, 'third', 'vk'), video(1, 3, 'third-copy'), video(1, 4, 'fourth-vk', 'vk'),
        video(1, 4, 'fourth'), video(1, null, 'extra'), video(2, 2, 'second'), video(1, 0, 'bundle'),
        video(1, 3, 'saved')];
    const seen = entry => alreadyWatched.has(entry.season + ':' + entry.number);
    assert.equal(nextUnwatched(videos, previous, seen).video.id, 'fourth');
    alreadyWatched.add('1:4');
    alreadyWatched.add('1:5');
    assert.equal(nextUnwatched(videos, previous, seen).video.id, 'second');
    assert.equal(nextUnwatched([video(1, 2, 'other-upload'), video(2, 1, 'saved')], previous, seen), undefined);
});

function arrange() {
    const searched = [];
    const group = {entries:[], searching:{}, failures:{}, lookups:{}};
    const scope = {
        seasonGroup:group, contextEpisode:0, initialLoading:{},
        watchKey:entry => entry.season + ':' + entry.number,
        watched:() => false,
        availableSeasons:() => [1,2,3],
        searchResumeSeason(group, season, visibleSources) {
            searched.push([season, visibleSources.map(source => source.id)]);
            return (group.lookups[season] = {pending:1, results:{}, entries:[]});
        }
    };
    const plan = vm.runInNewContext(choice + selection + '\nresumeAfterWatched', scope);
    return {group, searched, scope, plan:visible => plan(previous, visible)};
}

test('resume waits for current sources, then searches known later seasons in order', () => {
    const {group, searched, plan} = arrange();
    const visible = [sources[1]];
    group.searching.vk = true;
    assert.equal(plan(visible).status, 'Ищем следующую серию…');
    assert.deepEqual(searched, []);
    group.searching.vk = false;
    assert.equal(plan(visible).status, 'Ищем следующую серию…');
    assert.deepEqual(searched, [[2,['vk']]]);
    group.lookups[2].pending = 0;
    assert.equal(plan(visible).status, 'Ищем следующую серию…');
    assert.deepEqual(searched, [[2,['vk']],[3,['vk']]]);
    group.lookups[3].pending = 0;
    const later = video(3, 5, 'available', 'vk');
    group.lookups[3].entries.push({...video(3, 1, 'upload-part', 'vk'), part: true}, later);
    assert.equal(plan(visible).entry, later);
    assert.equal(plan(visible).results, group.lookups[3].results);
});

test('an empty or failed search shows a status and cannot replay a completed episode', () => {
    const {group, searched, scope, plan} = arrange();
    scope.availableSeasons = () => [1, 2];
    group.entries.push(video(1, 2, 'saved'), video(1, 2, 'duplicate', 'vk'));
    group.failures.rutube = true;
    assert.equal(plan(sources).status, 'Не удалось проверить следующие серии');
    assert.deepEqual(searched, []);
    group.failures.rutube = false;
    plan(sources);
    group.lookups[2].pending = 0;
    const next = plan(sources);
    assert.equal(next.entry, undefined);
    assert.equal(next.status, 'Следующая серия не найдена');
    group.lookups[2].failed = true;
    assert.equal(plan(sources).status, 'Не удалось проверить сезон 2');
});
