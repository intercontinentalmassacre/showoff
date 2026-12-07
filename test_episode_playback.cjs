'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const plugin = fs.readFileSync(require.resolve('./showoff.js'), 'utf8');

function events() {
    const listeners = new Map();
    return {
        follow(name, callback) {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name).add(callback);
        },
        remove(name, callback) { listeners.get(name)?.delete(callback); },
        send(name, data) { for (const callback of [...(listeners.get(name) || [])]) callback(data); }
    };
}

function playbackFixture(player = 'android', quality = '720', playPart = false) {
    const calls = [];
    const storage = {showoff_server_url: 'https://showoff.test', showoff_preferred_quality: quality};
    const played = [];
    const notices = [];
    const roads = {};
    const playerEvents = events();
    const videoEvents = events();
    const timelineEvents = events();
    let open = false;
    let active;
    let Component;
    const item = {find: () => ({text: () => ''})};
    const $ = {extend: Object.assign, trim: text => text.trim(), ajax(options) {
        const xhr = {
            status: 'pending',
            done(fn) { this.success = fn; return this; },
            fail(fn) { this.failure = fn; return this; },
            always(fn) { (this.finished ||= []).push(fn); return this; },
            abort() { this.status = 'rejected'; this.finished.forEach(fn => fn()); },
            state() { return this.status; }
        };
        calls.push({params: options.data, reply(url) {
            xhr.status = 'resolved';
            xhr.success({url});
            xhr.finished.forEach(fn => fn());
        }, reject(code) {
            xhr.status = 'rejected';
            xhr.failure({responseJSON: code && {error: 'Разрешение недоступно', code}}, 'error');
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
        Platform: {is: platform => platform === player},
        Player: {
            play(data) {
                open = true;
                played.push(data);
                playerEvents.send(player === 'android' ? 'external' : 'start', data);
            },
            opened: () => open,
            close() { open = false; playerEvents.send('destroy'); },
            playlist() {},
            listener: playerEvents
        },
        PlayerVideo: {listener: videoEvents},
        Noty: {show: message => notices.push(message)},
        Storage: {
            get: (name, fallback) => storage[name] || fallback,
            set: (name, value) => { storage[name] = value; },
            field: name => ({player, playlist_next: true})[name]
        },
        Utils: {hash: identity => identity},
        Timeline: {
            view: hash => ({hash, time: 0, duration: 0, percent: 0, ...roads[hash]}),
            listener: timelineEvents
        }
    };
    const source = plugin.replace('        function search(source, section) {',
        '        this.playEpisodeForTest = play;\n' +
        '        this.episodeEntryForTest = episodeEntry;\n' +
        '        this.preferredQualityForTest = preferredQuality;\n' +
        '        function search(source, section) {');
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
    const full = episode(rutube, 2, 'rutube-e2');
    episode(rutube, 2, 'duplicate-e2');
    episode(vk, 1, 'vk-e1');

    const screen = new Component({series: true, movie: {id: 42, episode_run_time: [31]}});
    screen.activity = {};
    active = {activity: screen.activity};
    storage.account = {profile: {id: 5}};
    const part = screen.episodeEntryForTest(rutube, {
        id: 'rutube-part-6', title: 'Джеймс Мэй: О, Повар! 2 Сезон 2 Серия / 6 Часть', duration: 183
    }, group);
    part.item = item;
    group.entries.push(part);
    const selected = playPart ? part : full;
    screen.playEpisodeForTest(selected.source, selected.video, item, null, selected);
    return {calls, played, storage, notices, roads, player: Lampa.Player, videoEvents,
        preferredQuality: screen.preferredQualityForTest,
        update: (hash, road) => timelineEvents.send('update', {data: {hash, road}})};
}

test('playing an upload part tracks only that upload and does not replace the full-episode resume point', () => {
    const {calls, played, storage, videoEvents} = playbackFixture('inner', '720', true);
    const previous = {season: 2, episode: 1, source: 'vk', id: 'vk-e1', title: 'Первый эпизод'};
    storage.showoff_resume_5 = {'["tmdb","42"]': previous};
    assert.deepEqual(calls.map(call => call.params.id), ['rutube-part-6']);
    calls.shift().reply('https://example.test/part-6.mp4');
    assert.equal(played[0].episode, undefined);
    assert.equal(played[0].playlist, undefined);
    assert.match(played[0].title, /6 Часть$/);
    videoEvents.send('play');
    videoEvents.send('ended');
    assert.deepEqual({...storage.showoff_watched_5}, {'["rutube","rutube-part-6"]': true});
    assert.deepEqual(lastPlayed(storage), previous);
    assert.equal(calls.length, 0);
});

function lastPlayed(storage, profile = 5) {
    return Object.values(storage['showoff_resume_' + profile] || {})[0];
}

test('Android receives concrete neighboring episodes, with one entry per episode', () => {
    const {calls, played} = playbackFixture();
    assert.deepEqual({...calls[0].params}, {source: 'rutube', id: 'rutube-e2', quality: '720'});
    calls.shift().reply('https://example.test/selected.mp4');
    assert.deepEqual(calls.map(call => call.params.id), ['vk-e1', 'rutube-e3']);
    assert.deepEqual(calls.map(call => call.params.quality), ['720', '720']);
    for (const call of calls) call.reply('https://example.test/' + call.params.id + '.mp4');
    const playback = played[0];
    assert.equal(playback.url, playback.playlist[1].url);
    assert.deepEqual(Array.from(playback.playlist, entry => entry.episode), [1, 2, 3]);
    assert.equal(playback.title, '"Обычный & $5" ＜title>＄&｛@player}');
});

test('Android inferred completion does not mark skipped episodes as watched', () => {
    const {calls, played, storage, update} = playbackFixture();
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

test('Android saves the launched copy and moves to neighbors only on confirmed progress', () => {
    const {calls, played, storage, update} = playbackFixture();
    calls.shift().reject('quality_unavailable');
    calls.shift().reply('https://example.test/selected-vk.mp4');
    assert.equal(lastPlayed(storage), undefined);
    calls.shift().reply('https://example.test/previous.mp4');
    assert.equal(lastPlayed(storage), undefined);
    calls.shift().reply('https://example.test/next.mp4');
    assert.equal(lastPlayed(storage)?.id, 'vk-e2');
    assert.equal(lastPlayed(storage)?.source, 'vk');

    const [previous, , next] = played[0].playlist;
    update(previous.timeline.hash, {percent: 100, duration: 0, time: 0});
    assert.equal(lastPlayed(storage)?.id, 'vk-e2');
    storage.account = {profile: {id: 9}};
    update(next.timeline.hash, {percent: 12, duration: 100, time: 12});
    assert.equal(lastPlayed(storage)?.id, 'rutube-e3');
    assert.equal(lastPlayed(storage, 9), undefined);

    // New native clients report opened playlist items with the current item last.
    previous.callback();
    assert.equal(lastPlayed(storage)?.id, 'vk-e1');
});

test('the web player saves successful starts of resolved copies and leaves failed transitions alone', () => {
    const {calls, played, storage, player, videoEvents} = playbackFixture('inner');
    calls.shift().reject('quality_unavailable');
    calls.shift().reply('https://example.test/selected-vk.mp4');
    assert.equal(lastPlayed(storage), undefined);
    videoEvents.send('play');
    assert.equal(lastPlayed(storage)?.id, 'vk-e2');

    const [previous, , next] = played[0].playlist;
    next.url(() => { player.close(); player.play(next); });
    calls.shift().reply('https://example.test/next.mp4');
    assert.equal(lastPlayed(storage)?.id, 'vk-e2');
    videoEvents.send('play');
    assert.equal(lastPlayed(storage)?.id, 'rutube-e3');
    previous.url(() => assert.fail('transition launched'));
    calls.shift().reject();
    assert.equal(lastPlayed(storage)?.id, 'rutube-e3');
});

test('web and Android use the same timeline and replay completed episodes from the start', () => {
    const web = playbackFixture('inner');
    const android = playbackFixture();
    const hash = 'showoff:showoff_watched_5:[["tmdb",42],2,2]';
    web.roads[hash] = {time: 210, duration: 1000, percent: 21};
    android.roads[hash] = {time: 950, duration: 1000, percent: 95};
    web.calls.shift().reply('https://example.test/selected.mp4');
    android.calls.shift().reply('https://example.test/selected.mp4');
    for (const call of android.calls) call.reply('https://example.test/' + call.params.id + '.mp4');
    assert.equal(web.played[0].timeline.hash, android.played[0].timeline.hash);
    assert.equal(web.played[0].timeline.time, 210);
    assert.equal(android.played[0].timeline.time, 0);

    // Android.openPlayer refreshes timeline fields before handing the item to the APK.
    Object.assign(android.played[0].timeline, android.roads[hash]);
    assert.equal(JSON.parse(JSON.stringify(android.played[0])).timeline.time, 0);
});

test('playback tries the preferred quality on alternative copies before per-video Auto', () => {
    const {calls, played, preferredQuality} = playbackFixture('inner', '1080');
    assert.equal(calls[0].params.id, 'rutube-e2');
    calls.shift().reject('quality_unavailable');
    assert.deepEqual({...calls[0].params}, {source: 'vk', id: 'vk-e2', quality: '1080'});
    calls.shift().reject('quality_unavailable');
    assert.deepEqual({...calls[0].params}, {source: 'rutube', id: 'duplicate-e2', quality: '1080'});
    calls.shift().reject();
    assert.deepEqual({...calls[0].params}, {source: 'rutube', id: 'rutube-e2', quality: 'auto'});
    calls.shift().reply('https://example.test/selected-auto.mp4');
    assert.equal(calls.length, 0);
    assert.equal(preferredQuality(), '1080');

    const next = played[0].playlist[2];
    let advanced = false;
    next.url(() => { advanced = true; });
    assert.equal(calls[0].params.quality, '1080');
    calls.shift().reply('https://example.test/next-1080.mp4');
    assert.equal(advanced, true);
    assert.equal(next.url, 'https://example.test/next-1080.mp4');
});

test('a connection error cannot trigger a request in Auto', () => {
    const {calls, played, notices} = playbackFixture('inner', '720');
    calls.shift().reply('https://example.test/selected.mp4');
    played[0].playlist[0].url(() => assert.fail('transition launched'));
    assert.deepEqual({...calls[0].params}, {source: 'vk', id: 'vk-e1', quality: '720'});
    calls.shift().reject();
    assert.equal(calls.length, 0);
    assert.equal(notices.length, 1);
});
