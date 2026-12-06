'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const plugin = fs.readFileSync(require.resolve('./showoff.js'), 'utf8');

function nativeFixture() {
    const calls = [];
    const storage = {showoff_server_url: 'https://showoff.test'};
    const played = [];
    let active;
    let Component;
    let updateTimeline;
    const item = {find: () => ({text: () => ''})};
    const $ = {extend: Object.assign, trim: text => text.trim(), ajax(options) {
        const xhr = {
            status: 'pending',
            done(fn) { this.success = fn; return this; },
            fail() { return this; },
            always(fn) { (this.finished ||= []).push(fn); return this; },
            abort() { this.status = 'rejected'; this.finished.forEach(fn => fn()); },
            state() { return this.status; }
        };
        calls.push({params: options.data, reply(url) {
            xhr.status = 'resolved';
            xhr.success({url});
            xhr.finished.forEach(fn => fn());
        }});
        return xhr;
    }};
    const Lampa = {
        Controller: {enabled: () => ({name: 'content'})},
        Activity: {active: () => active},
        Component: {add(name, implementation) { Component = implementation; }},
        SettingsApi: {addComponent() {}, addParam() {}},
        Listener: {follow() {}},
        Explorer: class {},
        Scroll: class {},
        Platform: {is: platform => platform === 'android'},
        Player: {play(data) { played.push(data); }},
        Storage: {
            get: (name, fallback) => storage[name] || fallback,
            set: (name, value) => { storage[name] = value; },
            field: name => ({player:'android', playlist_next: true})[name]
        },
        Utils: {hash: identity => identity},
        Timeline: {
            view: hash => ({hash, time: 0, duration: 0, percent: 0}),
            listener: {follow(event, callback) { updateTimeline = callback; }}
        }
    };
    const source = plugin.replace('        function search(source, section) {',
        '        this.playEpisodeForTest = play;\n        function search(source, section) {');
    vm.runInNewContext(source, {window: {appready:true}, $, Lampa, setTimeout, clearTimeout});

    const group = {entries: []};
    const rutube = {id: 'rutube'};
    const vk = {id: 'vk'};
    function episode(source, number, id) {
        const entry = {source, number, season: 2, video: {id, title: '"Обычный & $5" <title>$&{@player}'}, group, item};
        group.entries.push(entry);
        return entry;
    }
    episode(vk, 3, 'vk-e3');
    episode(rutube, 3, 'rutube-e3');
    episode(vk, 2, 'vk-e2');
    const selected = episode(rutube, 2, 'rutube-e2');
    episode(rutube, 2, 'duplicate-e2');
    episode(vk, 1, 'vk-e1');

    const screen = new Component({series: true, movie: {id: 42}});
    screen.activity = {};
    active = {activity: screen.activity};
    storage.account = {profile: {id: 5}};
    screen.playEpisodeForTest(selected.source, selected.video, item, '720', selected);
    return {calls, played, storage, update: (hash, road) => updateTimeline({data: {hash, road}})};
}

test('Android receives concrete neighboring episodes, with one entry per episode', () => {
    const {calls, played} = nativeFixture();
    assert.deepEqual({...calls[0].params}, {source: 'rutube', id: 'rutube-e2', quality: '720'});
    calls.shift().reply('https://example.test/selected.mp4');
    assert.deepEqual(calls.map(call => call.params.id), ['vk-e1', 'rutube-e3']);
    for (const call of calls) call.reply('https://example.test/' + call.params.id + '.mp4');
    const playback = played[0];
    assert.equal(playback.url, playback.playlist[1].url);
    assert.deepEqual(Array.from(playback.playlist, entry => entry.episode), [1, 2, 3]);
    assert.equal(playback.title, '"Обычный & $5" ＜title>＄&｛@player}');
});

test('Android inferred completion does not mark skipped episodes as watched', () => {
    const {calls, played, storage, update} = nativeFixture();
    calls.shift().reply('https://example.test/selected.mp4');
    for (const call of calls) call.reply('https://example.test/' + call.params.id + '.mp4');
    const [skipped, selected] = played[0].playlist;
    update(skipped.timeline.hash, {percent: 100, duration: 0, time: 0});
    assert.equal(storage.showoff_watched_5, undefined);
    storage.account = {profile: {id: 9}};
    update(selected.timeline.hash, {percent: 93, duration: 1000, time: 930});
    assert.deepEqual({...storage.showoff_watched_5}, {'[["tmdb",42],2,2]': true});
    assert.equal(storage.showoff_watched_9, undefined);
});
