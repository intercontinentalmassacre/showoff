'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('./showoff.js'), 'utf8');
const helpers = source.slice(source.indexOf('    function rutubeMediaUrl('), source.indexOf('    function TvChannels('));
const master = 'https://bl.rutube.ru/live.m3u8';

function fixture(version = '1.12.5-552', inner = true) {
    const calls = [];
    const launches = [];
    const modes = [];
    const notices = [];
    function StandardLoader() {
        this.stats = {loading: {}};
        this.load = context => calls.push({ordinary: context.url});
        this.abort = () => {};
        this.destroy = () => {};
    }
    const Hls = {isSupported: () => true, DefaultConfig: {loader: StandardLoader}};
    const Lampa = {
        Platform: {is: name => name === 'android'},
        Storage: {get: (name, fallback) => name === 'showoff_tv_inner_android' && inner !== null ? inner : fallback},
        Android: {httpReq(params, handlers) {calls.push({params, handlers});}},
        Noty: {show: message => notices.push(message)},
        Player: {
            runas: mode => modes.push(mode),
            iptv: options => launches.push({options, loader:Hls.DefaultConfig.loader})
        }
    };
    const window = {Hls, AndroidJS:{httpReq() {}, openPlayer() {}, appVersion: () => version}};
    const api = vm.runInNewContext(helpers + '\n({withAndroidTvHls, launchTvPlayer})',
        {window, Hls, Lampa, performance, setTimeout, clearTimeout, atob});
    return {api, calls, Hls, StandardLoader, launches, modes, notices};
}

test('TV playback selects integrated Android HLS with an instance-scoped loader', () => {
    const {api, Hls, StandardLoader, launches, modes} = fixture();
    api.launchTvPlayer({url:master, hls_type:'native'});
    assert.deepEqual(modes, ['inner', '']);
    assert.equal(launches[0].options.hls_type,'hlsjs');
    assert.equal(launches[0].options.launch_player,'inner');
    assert.notEqual(launches[0].loader, StandardLoader);
    assert.equal(Hls.DefaultConfig.loader, StandardLoader);

    api.launchTvPlayer({url:'http://showoff.test/live/a.m3u8'});
    assert.equal(launches[1].loader, StandardLoader);
    assert.deepEqual(modes, ['inner', '', 'inner', '']);
    assert.throws(() => api.withAndroidTvHls(master, () => {throw Error('player failed');}));
    assert.equal(Hls.DefaultConfig.loader, StandardLoader);
});

test('Android HTTP preserves binary media, byte ranges, and cancellation', () => {
    const {api, calls, Hls} = fixture();
    const loader = api.withAndroidTvHls(master, () => new Hls.DefaultConfig.loader({}));
    let response;
    const bytes = Buffer.from([0x47, 0x80, 0xff]);
    const context = {url:'https://edge.rtbcdn.ru/segment.ts', rangeStart:2, rangeEnd:5, responseType:'arraybuffer'};
    loader.load(context, {timeout:3000}, {onSuccess: value => {response = value;}});
    assert.deepEqual({...calls[0].params.headers}, {Range:'bytes=2-4'});
    assert.equal(calls[0].params.dataType,'base64');
    calls.shift().handlers.complite(JSON.stringify({body:bytes.toString('base64'), encoding:'base64', currentUrl:context.url}));
    assert.deepEqual(Buffer.from(response.data), bytes);

    loader.load(context, {timeout:3000}, {onSuccess: () => assert.fail('obsolete fragment reached the player')});
    loader.abort();
    calls.shift().handlers.complite({body:bytes.toString('base64'), encoding:'base64'});
    assert.equal(loader.stats.aborted, true);

    const nonRutube = api.withAndroidTvHls(master, () => new Hls.DefaultConfig.loader({}));
    nonRutube.load({url:'https://other.example/live.m3u8'}, {}, {});
    assert.deepEqual(calls, [{ordinary:'https://other.example/live.m3u8'}]);
});

test('older APKs retain external playback and keep the server path in Lampa', () => {
    const {api, StandardLoader, launches, modes, notices} = fixture('1.12.4-550');
    api.launchTvPlayer({url:master, hls_type:'native'});
    assert.deepEqual(modes, ['android', '']);
    assert.equal(launches[0].options.hls_type, 'native');
    assert.equal(launches[0].loader, StandardLoader);
    assert.equal(notices.length, 1);

    api.launchTvPlayer({url:'http://showoff.test/live/a.m3u8'});
    assert.deepEqual(modes, ['android', '', 'inner', '']);
    assert.equal(notices.length, 1);
});

test('a build with no binary encoding does not retry as an integrated Android stream', () => {
    const {api, calls, Hls, launches, modes, notices} = fixture('1.13.7-RuStore-600');
    const loader = api.withAndroidTvHls(master, () => new Hls.DefaultConfig.loader({}));
    let error;
    loader.load({url:'https://edge.rtbcdn.ru/segment.ts', responseType:'arraybuffer'}, {}, {onError: value => {error = value;}});
    calls.shift().handlers.complite({body:'unsupported binary'});
    assert.equal(error.code, 415);
    assert.equal(notices.length, 1);

    api.launchTvPlayer({url:master, hls_type:'native'});
    assert.deepEqual(modes, ['android', '']);
    assert.equal(launches[0].options.hls_type, 'native');
});

test('direct Android TV defaults to system playback without disabling the server route', () => {
    const {api, StandardLoader, launches, modes, notices} = fixture(undefined, null);
    api.launchTvPlayer({url:master, hls_type:'native'});
    assert.deepEqual(modes, ['android', '']);
    assert.equal(launches[0].options.launch_player, 'android');
    assert.equal(launches[0].options.hls_type, 'native');
    assert.equal(launches[0].loader, StandardLoader);
    assert.deepEqual(notices, []);

    api.launchTvPlayer({url:'http://showoff.test/live/a.m3u8'});
    assert.equal(launches[1].options.launch_player, 'inner');
    assert.deepEqual(modes, ['android', '', 'inner', '']);
});

test('bridge-local oversized fragments route only that channel to system playback after Back', () => {
    const {api, calls, launches, StandardLoader, notices} = fixture();
    api.launchTvPlayer({url:master, hls_type:'native'}, 'channel-one');
    const loader = new launches[0].loader({});
    const context = {url:'https://edge.rtbcdn.ru/segment.ts', responseType:'arraybuffer'};
    const errors = [];
    loader.load(context, {}, {onError: value => errors.push(value.code)});
    calls.shift().handlers.complite({body:'[Response too large, skipped]'});
    loader.load(context, {}, {onError: value => errors.push(value.code)});
    calls.shift().handlers.complite({body:'[Response too large, skipped]'});
    assert.deepEqual(errors,[413,413]);
    assert.equal(notices.length,1);
    assert.match(notices[0],/Назад/);
    assert.equal(launches.length,1); // No surprise player launch in the current session.
    api.launchTvPlayer({url:master+'?new-url=1',hls_type:'native'}, 'channel-one');
    assert.equal(launches[1].options.launch_player,'android');
    assert.equal(launches[1].loader, StandardLoader);
    api.launchTvPlayer({url:master,hls_type:'native'}, 'channel-two');
    assert.equal(launches[2].options.launch_player,'inner');
    assert.notEqual(launches[2].loader, StandardLoader);
    api.launchTvPlayer({url:'https://showoff.test/live/a.m3u8'}, 'channel-one');
    assert.equal(launches[3].options.launch_player,'inner');
});

test('upstream HTTP errors never trigger Android bridge fallback', () => {
    const {api,calls,launches,notices} = fixture();
    api.launchTvPlayer({url:master},'channel-one');
    const loader = new launches[0].loader({});
    for (const status of [403,413,415]) {
        let error;
        loader.load({url:'https://edge.rtbcdn.ru/seg.ts',responseType:'arraybuffer'}, {}, {onError: e=>{error=e;}});
        calls.shift().handlers.error({status});
        assert.equal(error.code,status);
    }
    api.launchTvPlayer({url:master},'channel-one');
    assert.equal(launches[1].options.launch_player,'inner');
    assert.deepEqual(notices,[]);
});
