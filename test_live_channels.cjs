'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const plugin = fs.readFileSync(require.resolve('./showoff.js'), 'utf8');

function device() {
    const calls = [];
    const $ = {
        trim: value => value.trim(),
        Deferred() {
            let done, fail;
            return {
                promise(extras) {return Object.assign(extras, {
                    done(fn) {done = fn; return this;}, fail(fn) {fail = fn; return this;}
                });},
                resolve(value) {done?.(value);}, reject(value) {fail?.(value);}
            };
        }
    };
    const Lampa = {
        Reguest: class {
            native(url, reply, reject, body, options) {calls.push({url, reply, reject, body, options});}
            timeout() {}
        },
        Listener: {follow() {}}
    };
    const source = plugin.replace('    function install() {', '    window.requestForTest = directRequest;\n    function install() {');
    const window = {};
    vm.runInNewContext(source, {window, Lampa, $});
    return {calls, request: window.requestForTest};
}

test('a live broadcast carrying the film title stays out of the direct movie search', () => {
    const {calls, request} = device();
    const movie = {id: 'a'.repeat(32), title: 'Один дома'};
    let result;
    request('/search', {source: 'rutube', q: movie.title}).done(data => { result = data; });
    calls.shift().reply({results: [
        {...movie, id: 'b'.repeat(32), is_livestream: true, stream_type: 'broadcast'}, movie
    ]});
    assert.deepEqual(Array.from(result.items, video => video.id), [movie.id]);
});

test('direct catalog paginates the official TV feed and ignores unavailable entries', () => {
    const {calls, request} = device();
    const channel = {id:'a'.repeat(32), title:'  RUTUBE  TV  ', stream_type:'broadcast', is_livestream:true,
        author:{avatar_url:'https://pic.rtbcdn.ru/user/logo.jpg'}, thumbnail_url:'https://pic.rtbcdn.ru/video/cover.jpg',
        broadcast_category:[{id:1,name:'Все прямые эфиры'}, {name:' ВСЕ  ПРЯМЫЕ ЭФИРЫ '}, {id:4,name:' Федеральные '},
            {name:'федеральные'}, {id:5,name:'Кино  и  сериалы'}, {name:' '}, null]};
    const fallback = {...channel, id:'d'.repeat(32), thumbnail_url:'http://pic.rtbcdn.ru/insecure.jpg', broadcast_category:null};
    let result;
    request('/channels', {source:'rutube'}).done(data => {result = data;});
    assert.match(calls[0].url, /^https:\/\/rutube\.ru\/api\/v2\/video\/stream\/tvbroadcastinfo\/\?/);
    calls.shift().reply({results:[channel, {...channel, id:'b'.repeat(32), is_paid:true},
        {...channel, id:'c'.repeat(32), origin_type:'ifrm'}], has_next:true});
    assert.match(calls[0].url, /&page=2$/);
    calls.shift().reply({results:[channel, fallback]});
    assert.deepEqual(JSON.parse(JSON.stringify(result)), {items:[
        {id:channel.id, title:'RUTUBE TV', thumbnail:channel.thumbnail_url, groups:['Федеральные', 'Кино и сериалы']},
        {id:fallback.id, title:'RUTUBE TV', thumbnail:channel.author.avatar_url, groups:[]},
    ]});
});

test('direct live playback checks access and selects a clear HLS playlist from the official response', () => {
    const {calls, request} = device();
    const id = 'a'.repeat(32);
    const denied = 'https://bl.rutube.ru/denied.m3u8';
    const accessible = 'https://edge.rtbcdn.ru/live.m3u8?temporary_token=x';
    let result;
    request('/play', {source:'rutube', id, live:'1'}).done(data => {result = data;});
    calls.shift().reply({stream_type:'broadcast', has_video:true, acl_access:{allowed:true}, live_streams:{hls:[
        {url:'http://127.0.0.1/local.m3u8'}, {url:denied}, {url:accessible}
    ]}});
    assert.equal(calls[0].url, denied);
    calls.shift().reject({status:403});
    assert.equal(calls[0].url, accessible);
    calls.shift().reply('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=200000\nmedia.m3u8');
    assert.deepEqual({...result}, {url:accessible, hls_type:'native'});

    let error;
    request('/play', {source:'rutube', id, live:'1'}).fail(value => {error = value.responseJSON;});
    calls.shift().reply({stream_type:'broadcast', acl_access:{allowed:false}, live_streams:{hls:[{url:accessible}]}});
    assert.equal(error.code, 'live_unavailable');
    assert.equal(error.retryable, false);
    assert.equal(calls.length, 0);
});
