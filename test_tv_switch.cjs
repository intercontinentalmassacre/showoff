'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('./showoff.js'), 'utf8');
const session = source.slice(source.indexOf('    function startTvSession('), source.indexOf('    function TvChannels('));

test('IPTV keeps the playing channel until the latest selection is ready', () => {
    const channels = ['one', 'two', 'three', 'four'].map(id => ({id, title: id}));
    const calls = [], tuned = [], notices = [];
    let options, position, selected, playing, key, closed;
    const tv = {
        playning: () => options,
        redrawChannel() { selected = options.onGetChannel(position); },
        prevChannel() { if (position > 0) { position--; this.redrawChannel(); } },
        nextChannel() { if (position + 1 < options.total) { position++; this.redrawChannel(); } },
        play() { if (selected !== playing) options.onPlay(playing = selected); }
    };
    const scope = {
        Lampa: {
            PlayerIPTV: tv, Controller: {enabled: () => ({name: 'player'})}, Noty: {show: s => notices.push(s)},
            Keypad: {listener: {follow(event, fn) {key = fn;}, remove(event, fn) {if (fn === key) key = null;}}},
            Player: {listener: {follow(event, fn) {closed = fn;}, remove(event, fn) {if (fn === closed) closed = null;}}}
        },
        providerRequest(path, params, done, failed) {
            const req = {id: params.id, done, failed, abort() { this.aborted = true; }};
            calls.push(req);
            return req;
        },
        withAndroidTvHls(url, change) {change();},
        launchTvPlayer(input) {
            options = input;
            position = options.position;
            tv.redrawChannel();
            tv.play();
        }
    };
    const start = vm.runInNewContext(session + '\nstartTvSession', scope);
    start(channels, 1, {url: 'two.m3u8'}, channel => tuned.push(channel.id));
    const press = code => key({code, enabled: true, event: {preventDefault() {}}});

    press(40);
    assert.equal(selected.url, 'two.m3u8');
    press(38);
    assert.equal(calls[0].aborted, true);
    press(40);
    calls[0].done({url: 'expired-three.m3u8'});
    tv.play(); // OK while the next URL is still loading
    assert.deepEqual(tuned, ['two']);
    calls[1].failed('Недоступен');
    assert.equal(notices.length, 1);
    press(40);
    calls[2].done({url: 'four.m3u8'});
    assert.deepEqual(tuned, ['two', 'four']);
    assert.equal(options.url, 'four.m3u8');
    press(40);
    assert.equal(calls.length, 3);

    press(38);
    closed();
    assert.equal(calls[3].aborted, true);
    calls[3].done({url: 'late.m3u8'});
    assert.deepEqual(tuned, ['two', 'four']);
    assert.equal(key, null);
    assert.equal(closed, null);
});
