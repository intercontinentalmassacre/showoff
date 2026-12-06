/* Добавляется к сборке GitHub Pages. Прямые запросы выполняются на устройстве Lampa. */
(function () {
    'use strict';

    var tokenKey = 'showoff_device_vk_token';
    var apiSetting = 'showoff_server_url';
    var noStream = 'Источник не выдал HLS или MP4. Выберите другой ролик.';

    function serverUrl() {
        return $.trim(String(Lampa.Storage.get(apiSetting, '') || '')).replace(/\/+$/, '');
    }

    function settings() {
        var name = 'showoff';
        Lampa.SettingsApi.addComponent({
            component: name, name: 'Showoff', icon: '<svg><use xlink:href="#sprite-play"></use></svg>'
        });
        Lampa.SettingsApi.addParam({
            component: name,
            param: {name: apiSetting, type: 'input', values: '', 'default': ''},
            field: {name: 'Адрес сервера Showoff', description: 'Для браузера укажите URL своего сервера. Пустое поле включает прямой режим.'}
        });
        Lampa.SettingsApi.addParam({
            component: name, param: {name: 'showoff_vk_input', type: 'button'},
            field: {name: 'Токен VK Видео', description: 'Для прямого режима. Очистите поле, чтобы удалить токен с устройства.'},
            onChange: function () {
                Lampa.Input.edit({title: 'Токен VK Видео', value: localStorage.getItem(tokenKey) || '',
                    password: true, nosave: true, nomic: true}, function (value) {
                    if ($.trim(value)) localStorage.setItem(tokenKey, $.trim(value));
                    else localStorage.removeItem(tokenKey);
                });
            }
        });
    }

    function httpUrl(value) {
        return typeof value === 'string' && /^https?:\/\/[^/@\s]+\/\S*$/i.test(value);
    }

    function vkStream(files) {
        if (!files || typeof files !== 'object') return;
        var candidates = ['hls', 'hls_url', 'hls_ondemand'];
        [2160, 1440, 1080, 720, 480, 360, 240, 144].forEach(function (height) {
            candidates.push('mp4_' + height, 'url' + height, 'cache' + height);
        });
        for (var i = 0; i < candidates.length; i++) {
            if (httpUrl(files[candidates[i]])) return files[candidates[i]];
        }
    }

    function available(video) {
        return video && !video.is_paid && !video.is_deleted && !video.is_hidden && !video.is_locked &&
            !video.is_audio && !video.is_private && !video.content_restricted && !video.processing &&
            !video.converting && !video.upcoming && String(video.can_view) !== '0' && video.can_view !== false;
    }

    function direct(path, params) {
        var d = $.Deferred();
        var network = new Lampa.Reguest();
        var xhr = d.promise({
            abort: function () {
                network.clear();
                d.reject({}, 'abort');
            }
        });
        var rutube = params.source === 'rutube';
        var searching = path === '/search';

        function fail(message, retryable) {
            d.reject({responseJSON: {error: message, retryable: retryable !== false}});
        }

        function get(url, form, callback, type) {
            network.timeout(20000);
            network['native'](url, function (data) {
                try { callback(data); }
                catch (_) { fail('Не удалось прочитать ответ источника.'); }
            }, function () {
                fail('Нет доступа к источнику. В браузере укажите адрес сервера в настройках Showoff.');
            }, form || false, {dataType: type || 'json'});
        }

        function results(videos) {
            var items = [];
            var seen = {};
            videos.forEach(function (video) {
                if (!available(video)) return;
                var id = rutube ? video.id : video.owner_id + '_' + video.id;
                var valid = rutube ? /^[0-9a-f]{32}$/.test(id) : /^-?[1-9]\d*_[1-9]\d*$/.test(id);
                if (!valid || seen[id] || !video.title || items.length >= 20) return;
                seen[id] = true;
                items.push({id: id, title: video.title, duration: video.duration || 0,
                    author: rutube && video.author ? video.author.name : video.owner_name || ''});
            });
            d.resolve({items: items});
        }

        function stream(value) {
            if (httpUrl(value)) d.resolve({url: value});
            else fail(noStream);
        }

        if (rutube && searching) {
            get('https://rutube.ru/api/search/video/?perpage=20&query=' + encodeURIComponent(params.q),
                null, function (data) { results(data.results); });
        } else if (rutube) {
            get('https://rutube.ru/api/play/options/' + encodeURIComponent(params.id) + '/?format=json',
                null, function (data) {
                    if (!available(data) || data.has_video === false || data.has_video === 0 ||
                            data.drm_token || (data.acl_access && data.acl_access.allowed === false)) {
                        return fail('Этот ролик недоступен для прямого воспроизведения.');
                    }
                    var opts = data.video_balancer || {};
                    var urls = [opts.m3u8, opts.hls];
                    if (/\.(mp4|m3u8)([?#]|$)/i.test(opts['default'])) urls.push(opts['default']);
                    urls.push(opts.mp4);
                    stream(urls.filter(httpUrl)[0]);
                });
        } else {
            var token = localStorage.getItem(tokenKey);
            if (!token) {
                fail('Введите пользовательский токен в Настройки → Showoff → Токен VK Видео.', false);
                return xhr;
            }
            var form = searching ? {q: params.q, count: 20, sort: 2, adult: 0} : {videos: params.id};
            form.access_token = token;
            form.v = '5.199';
            get('https://api.vk.com/method/video.' + (searching ? 'search' : 'get'), form, function (data) {
                if (data.error) return fail('Ошибка VK API (' + Number(data.error.error_code) + '). Проверьте доступ токена к видео.');
                var items = data.response.items;
                if (searching) return results(items);
                var video = items[0] || {};
                if (!available(video) || video.owner_id + '_' + video.id !== params.id) return fail(noStream);
                var url = vkStream(video.files || {});
                if (url) return stream(url);
                if (!/^https:\/\/(?:vk\.com|vk\.ru|vkvideo\.ru)\/video_ext\.php\?/.test(video.player)) return fail(noStream);
                get(video.player, null, function (html) {
                    var blocks = /\bplayerParams\s*=\s*(\{[\s\S]+?\})\s*;/g;
                    var match;
                    while ((match = blocks.exec(html))) {
                        var entries;
                        try { entries = JSON.parse(match[1]).params; }
                        catch (_) { continue; }
                        if (!Array.isArray(entries)) continue;
                        for (var i = 0; i < entries.length; i++) {
                            url = vkStream(entries[i]);
                            if (url) return stream(url);
                        }
                    }
                    fail(noStream);
                }, 'text');
            });
        }
        return xhr;
    }

    window.ShowoffDirect = {settings: settings, serverUrl: serverUrl, request: direct};
})();
