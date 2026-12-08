/* Showoff — источник RUTUBE и VK Видео для Lampa */
(function () {
    'use strict';

    var base = "__SHOWOFF_BASE_URL__";
    var direct = base.indexOf("__SHOWOFF_") === 0;
    var sources = [{id: 'rutube', name: 'RUTUBE'}, {id: 'vk', name: 'VK Видео'}];
    var selectStyleBound = false;

    var tokenKey = 'showoff_device_vk_token';
    var guestSession;
    var guestClient = '52461373';
    var guestVersion = '?v=5.282&client_id=' + guestClient;
    var apiSetting = 'showoff_server_url';
    var noStream = 'Источник не выдал HLS или MP4. Выберите другой ролик.';
    var rutubeTv = 'https://rutube.ru/api/v2/video/stream/tvbroadcastinfo/?tvprogramm=false&alias=all&category=1&per_page=300&page=';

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
            component: name,
            param: {name: 'showoff_tv_inner_android', type: 'trigger', 'default': false},
            field: {name: 'Встроенный плеер ТВ на Android', description: 'Включите для переключения каналов стрелками. Если эфир не запускается, выключите для системного плеера.'}
        });
        Lampa.SettingsApi.addParam({
            component: name, param: {name: 'showoff_vk_input', type: 'button'},
            field: {name: 'Личный токен VK Видео (по желанию)', description: 'Пустое поле включает гостевой просмотр общедоступных видео.'},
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

    function vkStream(files, mp4Only) {
        if (!files || typeof files !== 'object') return;
        var candidates = mp4Only ? [] : ['hls_fmp4', 'hls', 'hls_url', 'hls_ondemand'];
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

    function positiveInt(value) {
        if (typeof value === 'string' && /^[0-9]{1,9}$/.test($.trim(value))) value = Number(value);
        return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;
    }

    function httpsThumbnail(value) {
        return httpUrl(value) && /^https:/i.test(value) ? value : '';
    }

    function vkThumbnail(video) {
        var groups = [video.image, video.first_frame];
        for (var i = 0; i < groups.length; i++) {
            if (!Array.isArray(groups[i])) continue;
            var images = groups[i].filter(function (image) { return image && httpsThumbnail(image.url); });
            images.sort(function (a, b) {
                var aw = positiveInt(a.width), bw = positiveInt(b.width);
                return Number(aw < 320) - Number(bw < 320) || Math.abs(aw - 320) - Math.abs(bw - 320) ||
                    Math.abs(aw * 9 - positiveInt(a.height) * 16) - Math.abs(bw * 9 - positiveInt(b.height) * 16);
            });
            if (images.length) return images[0].url;
        }
        return '';
    }

    function videoMetadata(video, rutube) {
        var fields = {thumbnail: rutube ? httpsThumbnail(video.thumbnail_url) : vkThumbnail(video)};
        var season = positiveInt(video.season), episode = positiveInt(video.episode);
        if (season) fields.season = season;
        if (episode) fields.episode = episode;
        if (typeof video.episode_title === 'string' && $.trim(video.episode_title)) {
            fields.episodeTitle = $.trim(video.episode_title);
        }
        return fields;
    }

    function directRequest(path, params) {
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
        var listingQualities = path === '/qualities';
        var live = path === '/play' && String(params.live) === '1';
        var selectedQuality = positiveInt(params.quality);

        function fail(message, retryable, code) {
            var detail = {error: message, retryable: retryable !== false};
            if (code) detail.code = code;
            d.reject({responseJSON: detail});
        }

        function get(url, form, callback, type, onError) {
            // Android sends objects as JSON. VK expects a URL-encoded POST body.
            var body = form ? $.param(form) : false;
            network.timeout(onError ? 6000 : 20000);
            network['native'](url, function (data) {
                try { callback(data); }
                catch (_) { fail('Не удалось прочитать ответ источника.'); }
            }, onError || function () {
                fail('Нет доступа к источнику. В браузере укажите адрес сервера в настройках Showoff.');
            }, body, {dataType: type || 'json'});
        }

        function results(videos) {
            var items = [];
            var seen = {};
            videos.forEach(function (video) {
                if (!available(video)) return;
                if (rutube ? video.is_livestream === true || video.stream_type === 'broadcast' :
                        String(video.live) === '1' || video.live === true) return;
                var id = rutube ? video.id : video.owner_id + '_' + video.id;
                var valid = rutube ? /^[0-9a-f]{32}$/.test(id) : /^-?[1-9]\d*_[1-9]\d*$/.test(id);
                var title = typeof video.title === 'string' ? $.trim(video.title) : '';
                if (!valid || seen[id] || !title || items.length >= 20) return;
                seen[id] = true;
                var item = videoMetadata(video, rutube);
                item.id = id;
                item.title = title;
                item.duration = video.duration || 0;
                item.author = (rutube && video.author ? video.author.name : video.owner_name) || '';
                items.push(item);
            });
            d.resolve({items: items});
        }

        function channelGroups(categories) {
            var groups = [];
            var seen = Object.create(null);
            seen['все прямые эфиры'] = true;
            (Array.isArray(categories) ? categories : []).forEach(function (category) {
                if (!category || String(category.id) === '1' || typeof category.name !== 'string') return;
                var name = category.name.trim().replace(/\s+/g, ' ');
                var key = name.toLowerCase();
                if (name && !seen[key]) {
                    seen[key] = true;
                    groups.push(name);
                }
            });
            return groups;
        }

        function channels(page, items, seen) {
            get(rutubeTv + page, null, function (data) {
                if (!Array.isArray(data.results)) return fail('RUTUBE вернул неверный список телеканалов.');
                data.results.forEach(function (channel) {
                    if (!available(channel) || channel.stream_type !== 'broadcast' || !channel.is_livestream ||
                            channel.is_adult || channel.origin_type === 'ifrm' ||
                            channel.common_subscription_product_codes && channel.common_subscription_product_codes.length) return;
                    var id = channel.id;
                    var title = typeof channel.title === 'string' ? $.trim(channel.title).replace(/\s+/g, ' ') : '';
                    if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id) || seen[id] || !title) return;
                    seen[id] = true;
                    items.push({id: id, title: title, thumbnail: httpsThumbnail(channel.thumbnail_url) ||
                        httpsThumbnail(channel.author && channel.author.avatar_url), groups: channelGroups(channel.broadcast_category)});
                });
                if (data.results.length && data.has_next && page < 5) channels(page + 1, items, seen);
                else d.resolve({items: items});
            });
        }

        function liveUnavailable() {
            fail('RUTUBE не открыл этот эфир для вашего подключения.', false, 'live_unavailable');
        }

        function liveDenied(response) {
            return Boolean(response && [401, 403, 404, 410, 451].indexOf(Number(response.status)) !== -1);
        }

        function liveNetworkError() {
            fail('Не удалось получить эфир RUTUBE. Попробуйте ещё раз.');
        }

        function openLive(data) {
            var access = data.acl_access;
            if (!available(data) || data.stream_type !== 'broadcast' || data.is_adult || data.has_video === false ||
                    data.has_video === 0 || data.drm_token || access && (access.allowed === false || access.allowed === 0 ||
                        access.allowed === '0' || access.allowed === 'false')) return liveUnavailable();
            var streams = data.live_streams && data.live_streams.hls;
            var urls = (Array.isArray(streams) ? streams : []).map(function (entry) {
                return entry && entry.is_video !== false && entry.url;
            }).filter(function (url, i, all) {
                return httpUrl(url) && /^https:\/\/(?:[a-z0-9-]+\.)+(?:rutube\.ru|rtbcdn\.ru)(?::443)?\/[^?#]+\.m3u8(?:[?#]|$)/i.test(url) &&
                    all.indexOf(url) === i;
            });
            var temporarilyUnavailable = false;

            function next() {
                var url = urls.shift();
                if (!url) return temporarilyUnavailable ? liveNetworkError() : liveUnavailable();
                get(url, null, function (manifest) {
                    if (!/^\s*#EXTM3U/.test(manifest) ||
                            /^#EXT-X-(?:SESSION-)?KEY:.*(?:METHOD=SAMPLE-AES|KEYFORMAT="(?!identity"))/im.test(manifest)) return next();
                    d.resolve({url: url, hls_type: 'native'});
                }, 'text', function (response) {
                    if (!liveDenied(response)) temporarilyUnavailable = true;
                    next();
                });
            }
            next();
        }

        function stream(value, nativePlayer) {
            if (httpUrl(value)) d.resolve(nativePlayer ? {url: value, native_player: true} : {url: value});
            else fail(noStream);
        }

        function qualityUnavailable() {
            fail('Для этого ролика недоступно выбранное качество.', true, 'quality_unavailable');
        }

        function openRutube(options) {
            var fallback = options['default'];
            var hls = [options.m3u8, options.hls];
            if (/\.m3u8(?:[?#]|$)/i.test(fallback)) hls.push(fallback);
            hls = hls.filter(function (url, i, all) { return httpUrl(url) && all.indexOf(url) === i; });
            var mp4 = options.mp4 || (/\.mp4(?:[?#]|$)/i.test(fallback) && fallback);
            var hasSource = hls.length > 0 || httpUrl(mp4);
            var incomplete = false;

            function ready(url) { d.resolve({url: url, hls_type: 'native'}); }

            function unavailableMaster() {
                incomplete = true;
                nextMaster();
            }

            function nextMaster() {
                var master = hls.shift();
                if (!master) {
                    if (incomplete && (listingQualities || selectedQuality)) {
                        return fail('Не удалось получить плейлист RUTUBE. Попробуйте ещё раз.');
                    }
                    if (listingQualities) return d.resolve({qualities: []});
                    if (selectedQuality && hasSource) return qualityUnavailable();
                    if (httpUrl(mp4)) return stream(mp4);
                    return fail('RUTUBE не отдал доступный плейлист этого ролика. Попробуйте другой результат.');
                }
                get(master, null, function (text) {
                    if (!/^\s*#EXTM3U/.test(text) || !/(?:^|\n)#EXT(?:-X-STREAM-INF|INF):/.test(text)) {
                        return unavailableMaster();
                    }
                    // Мастер нужен плееру для подключения отдельных звуковых дорожек и субтитров.
                    if (/#EXT-X-MEDIA:/.test(text) || !/#EXT-X-STREAM-INF:/.test(text)) {
                        if (listingQualities || selectedQuality) return nextMaster();
                        return ready(master);
                    }
                    var target = parseInt(Lampa.Storage.field('video_quality_default'), 10) || 1080;
                    var variants = [];
                    var entry = /^#EXT-X-STREAM-INF:([^\r\n]*)\r?\n([^#\r\n]+)/gm;
                    var streamCount = (text.match(/^#EXT-X-STREAM-INF:/gm) || []).length;
                    var match;
                    while ((match = entry.exec(text))) {
                        streamCount--;
                        var child = $.trim(match[2]);
                        if (!child || child.charAt(0) === '#') return unavailableMaster();
                        var height = /RESOLUTION=\d+x(\d+)/i.exec(match[1]);
                        var codecs = /\bCODECS="([^"]+)"/i.exec(match[1]);
                        if (!height || !codecs || !/\bavc[13]\./i.test(codecs[1]) || !/\bmp4a\./i.test(codecs[1]) ||
                                /[:,]AUDIO=/i.test(',' + match[1])) continue;
                        if (!httpUrl(child)) {
                            try { child = new URL(child, master).href; }
                            catch (_) { continue; }
                        }
                        if (httpUrl(child)) variants.push({height: Number(height[1]), url: child});
                    }
                    if (streamCount) return unavailableMaster();
                    if (!variants.length) {
                        if (listingQualities || selectedQuality) return nextMaster();
                        return ready(master);
                    }
                    if (listingQualities) {
                        var heights = variants.map(function (variant) { return variant.height; });
                        return d.resolve({qualities: heights.filter(function (height, i) {
                            return heights.indexOf(height) === i;
                        }).sort(function (a, b) { return b - a; })});
                    }
                    if (selectedQuality) {
                        variants = variants.filter(function (variant) { return variant.height === selectedQuality; });
                    }
                    variants.sort(function (a, b) {
                        if ((a.height <= target) !== (b.height <= target)) return a.height <= target ? -1 : 1;
                        return a.height <= target ? b.height - a.height : a.height - b.height;
                    });
                    var urls = variants.map(function (v) { return v.url; }).filter(function (url, i, all) {
                        return all.indexOf(url) === i;
                    }).slice(0, 3);

                    function nextVariant() {
                        var child = urls.shift();
                        if (!child) return nextMaster();
                        get(child, null, function (media) {
                            if (/^\s*#EXTM3U/.test(media) && /#EXTINF:/.test(media)) ready(child);
                            else unavailableVariant();
                        }, 'text', unavailableVariant);
                    }

                    function unavailableVariant() {
                        incomplete = true;
                        nextVariant();
                    }
                    nextVariant();
                }, 'text', unavailableMaster);
            }
            nextMaster();
        }

        function guestStream(files) {
            var playlists = [files.hls_fmp4, files.hls, files.hls_url, files.hls_ondemand].filter(function (url, i, all) {
                return httpUrl(url) && all.indexOf(url) === i;
            });
            function next() {
                var url = playlists.shift();
                if (!url) return stream(vkStream(files, true));
                get(url, null, function (text) {
                    if (/^\s*#EXTM3U/.test(text)) d.resolve({url: url, hls_type: 'native'});
                    else next();
                }, 'text', next);
            }
            next();
        }

        function openVkVideo(items, guest) {
            var video = items[0] || {};
            if (!available(video) || video.owner_id + '_' + video.id !== params.id) return fail(noStream);
            var files = video.files || {};
            if (listingQualities) {
                var heights = Object.keys(files).filter(function (key) {
                    return /^mp4_[1-9][0-9]{0,8}$/.test(key) && httpUrl(files[key]);
                }).map(function (key) { return Number(key.slice(4)); });
                return d.resolve({qualities: heights.sort(function (a, b) { return b - a; })});
            }
            if (selectedQuality) {
                var mp4 = files['mp4_' + selectedQuality];
                if (!httpUrl(mp4)) return qualityUnavailable();
                return stream(mp4, true);
            }
            var url = vkStream(files);
            if (url) return guest ? guestStream(video.files) : stream(url);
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
        }

        function guestRequest(renewed) {
            function load(session) {
                var method = searching ? 'https://api.vkvideo.ru/method/catalog.getVideoSearchWeb2' :
                    'https://api.vk.com/method/video.getByIds';
                var form = searching ? {q: params.q, count: 20, content_type: 'video'} :
                    {videos: params.id, video_fields: 'files'};
                form.access_token = session.access_token;
                get(method + guestVersion, form, function (payload) {
                    if (payload.error) {
                        var code = Number(payload.error.error_code);
                        if (code === 5 && !renewed) {
                            if (guestSession === session) guestSession = null;
                            return guestRequest(true);
                        }
                        if (code === 6) return fail('Слишком много запросов к VK. Попробуйте позже.');
                        return fail('VK Видео вернул ошибку ' + code + ' при гостевом запросе.');
                    }
                    if (searching) {
                        var videos = payload.response.catalog_videos;
                        if (videos === undefined && payload.response.catalog) return results([]);
                        if (!Array.isArray(videos)) return fail('VK вернул неверный список роликов.');
                        results(videos.map(function (item) { return item && item.video; }));
                    } else openVkVideo(payload.response.items, true);
                });
            }

            if (guestSession && guestSession.expired_at > Date.now() / 1000 + 30) return load(guestSession);
            get('https://login.vk.com/?act=get_anonym_token', {client_id: guestClient}, function (reply) {
                var session = reply.data;
                if (reply.type !== 'okay' || !session || !session.access_token) {
                    return fail('VK Видео не открыл гостевую сессию.');
                }
                guestSession = session;
                load(session);
            });
        }

        if (path === '/channels' || live) {
            if (!rutube) fail('Телеканалы доступны только для RUTUBE.', false);
            else if (!live) channels(1, [], {});
            else if (typeof params.id !== 'string' || !/^[0-9a-f]{32}$/.test(params.id)) fail('Некорректный ID телеканала.', false);
            else get('https://rutube.ru/api/play/options/' + params.id + '/?format=json', null, openLive, 'json', function (response) {
                if (liveDenied(response)) liveUnavailable();
                else liveNetworkError();
            });
            return xhr;
        }
        if (path === '/play' && params.quality && params.quality !== 'auto' && !selectedQuality) {
            fail('Некорректное качество.');
            return xhr;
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
                    openRutube(data.video_balancer || {});
                });
        } else {
            var token = localStorage.getItem(tokenKey);
            if (!token) guestRequest(false);
            else {
                var form = searching ? {q: params.q, count: 20, sort: 2, adult: 0} : {videos: params.id};
                form.access_token = token;
                form.v = '5.199';
                get('https://api.vk.com/method/video.' + (searching ? 'search' : 'get'), form, function (data) {
                    if (data.error && Number(data.error.error_code) === 5) return guestRequest(false);
                    if (data.error) return fail('Ошибка VK API (' + Number(data.error.error_code) + '). Проверьте личный токен или очистите его для гостевого режима.');
                    if (searching) results(data.response.items);
                    else openVkVideo(data.response.items);
                });
            }
        }
        return xhr;
    }

    function episodeParts(video) {
        var title = String(video.title || '');
        var compact = /\bs\s*0*(\d{1,3})[.\s_-]*e\s*0*(\d{1,4})(?:\s*[-–—]\s*(?:e\s*)?0*(\d{1,4})(?![\dp]))?\b/i.exec(title) ||
            /\b0*(\d{1,3})x0*(\d{1,4})(?:\s*[-–—]\s*(?:0*\d{1,3}x)?0*(\d{1,4})(?![\dp]))?\b/i.exec(title);
        var reversed = /(?:сери(?:я|и|ю|ей|й)|\bepisodes?)\s*[:№#-]?\s*0*(\d{1,4})(?:\s*[-–—]\s*0*(\d{1,4})(?![\dp]))?\s*[,.:№#-]*\s*(?:сезон(?:а|е|ом|ы|ов)?|\bseason)\s*[:№#-]?\s*0*(\d{1,3})/i.exec(title);
        var season = /(?:^|[^\d])0*(\d{1,3})\s*(?:-?й\s*)?(?:сезон(?:а|е|ом|ы|ов)?|season\b)/i.exec(title) ||
            /(?:сезон(?:а|е|ом|ы|ов)?|\bseason)\s*[:№#-]?\s*0*(\d{1,3})/i.exec(title);
        var remaining = compact ? title.slice(0, compact.index) + ' ' + title.slice(compact.index + compact[0].length) : title;
        if (!compact && reversed) remaining = title.slice(0, reversed.index) + ' ' + title.slice(reversed.index + reversed[0].length);
        else if (!compact && season) remaining = title.slice(0, season.index) + ' ' + title.slice(season.index + season[0].length);
        var episode = /(?:^|[^\d])0*(\d{1,4})(?:\s*[-–—]\s*0*(\d{1,4})(?![\dp]))?\s*(?:-?я\s*)?(?:сери(?:я|и|ю|ей|й)|episodes?\b)/i.exec(remaining) ||
            /(?:сери(?:я|и|ю|ей|й)|\bepisodes?)\s*[:№#-]?\s*0*(\d{1,4})(?:\s*[-–—]\s*(?:сери(?:я|и|ю|ей|й)\s*)?0*(\d{1,4})(?![\dp]))?/i.exec(remaining);
        if (episode && !compact) remaining = remaining.slice(0, episode.index) + ' ' + remaining.slice(episode.index + episode[0].length);
        var explicitSeason = Number(video.season);
        var explicitEpisode = Number(video.episode);
        var sn = explicitSeason || Number(compact ? compact[1] : reversed ? reversed[3] : season && season[1]);
        var parsedEpisode = Number(compact ? compact[2] : reversed ? reversed[1] : episode && episode[1]);
        var en = explicitEpisode || parsedEpisode;
        var rangeEnd = Number(video.episodeEnd || video.episode_end || (compact ? compact[3] : reversed ? reversed[2] : episode && episode[2]));
        if (explicitEpisode && parsedEpisode && explicitEpisode !== parsedEpisode && !video.episodeEnd && !video.episode_end) rangeEnd = 0;
        return {
            season: sn > 0 && isFinite(sn) ? sn : null,
            episode: en > 0 && isFinite(en) ? en : null,
            end: en > 0 && rangeEnd > en && isFinite(rangeEnd) ? rangeEnd : null,
            remaining: remaining
        };
    }

    function videoNumbers(video) {
        var parts = episodeParts(video);
        return {season: parts.season, episode: parts.episode, end: parts.end};
    }

    function matchesExactEpisode(video, season, episode, minimumSeconds) {
        var numbers = videoNumbers(video);
        var duration = Number(video.duration);
        if (numbers.season !== season || numbers.episode !== episode || numbers.end ||
                (duration > 0 && duration < minimumSeconds) || episodeUploadPart(video, minimumSeconds, numbers)) return false;

        // Provider metadata must not override a different episode or range in the title.
        var title = String(video.title || '');
        var label = episodeParts({title: title});
        if (label.end || (label.season && label.season !== season) ||
                (label.episode && label.episode !== episode)) return false;

        // The general season parser reads the first marker; exact selection must check all of them.
        var markers = /\bs\s*0*(\d{1,3})[.\s_-]*e\s*0*(\d{1,4})\b|\b0*(\d{1,3})x0*(\d{1,4})\b/gi;
        var marker;
        while ((marker = markers.exec(title))) {
            if (Number(marker[1] || marker[3]) !== season || Number(marker[2] || marker[4]) !== episode) return false;
        }
        return true;
    }

    function episodeLabel(video, seriesTitle, numbers) {
        numbers = numbers || videoNumbers(video);
        if (!numbers.episode) return String(video.title || '');
        var label = numbers.end ? 'Серии ' + numbers.episode + '–' + numbers.end : 'Серия ' + numbers.episode;
        var name = String(video.episodeTitle || '').trim();
        if (!name) {
            name = episodeParts(video).remaining;
            var series = String(seriesTitle || '').trim();
            if (series && name.slice(0, series.length).toLowerCase() === series.toLowerCase() &&
                    !/[A-Za-zА-Яа-яЁё0-9]/.test(name.charAt(series.length))) name = name.slice(series.length);
            name = name.replace(/\b(?:2160|1440|1080|720|480|360)p\b/ig, '')
                .replace(/[([{]\s*[,.;|:–—-]*\s*[)\]}]/g, '')
                .replace(/^[\s:;,.|/\\_–—()[\]{}-]+|[\s:;,.|/\\_–—()[\]{}-]+$/g, '').trim();
        }
        return name ? label + ' · ' + name : label;
    }

    var titleSeparator = /[^a-zа-яё0-9\u00c0-\u024f]+/g;
    try { titleSeparator = new RegExp('[^\\p{L}\\p{N}]+', 'gu'); } catch (_) {}

    function seriesTitleWords(value) {
        var text = value.toLowerCase();
        if (typeof text.normalize === 'function') {
            text = text.normalize('NFKD').replace(/([a-z])[\u0300-\u036f]+/g, '$1').normalize('NFC');
        }
        return text.replace(/ё/g, 'е').replace(/эй/g, 'ей').replace(/['’ʼ]/g, '').replace(titleSeparator, ' ').trim();
    }

    function cardTitles(object, locales) {
        var card = object.movie || object.card || {};
        var titles = [];
        var seen = Object.create(null);

        function add(title) {
            if (typeof title !== 'string' || !title.trim()) return;
            var clean = title.trim();
            var key = seriesTitleWords(clean);
            if (key && !seen[key]) {
                seen[key] = true;
                titles.push(clean);
            }
        }

        [object.seriesTitle, card.name, card.title, card.original_name, card.original_title].forEach(add);
        if (!titles.length) add(object.search || object.title);
        [card.alternative_titles, card.alternativeTitles, card.alternative_names, card.aliases, card.translations]
            .forEach(function (value) {
                var rows = Array.isArray(value) ? value : value && (value.results || value.titles || value.translations);
                if (!Array.isArray(rows)) return;
                rows.forEach(function (entry) {
                    if (!entry) return;
                    if (locales && ![entry.iso_3166_1, entry.iso_639_1].some(function (locale) {
                        return typeof locale === 'string' && locales.indexOf(locale.toUpperCase()) !== -1;
                    })) return;
                    if (typeof entry === 'string') add(entry);
                    else {
                        add(entry.name || entry.title);
                        if (entry.data) add(entry.data.name || entry.data.title);
                    }
                });
            });
        return titles;
    }

    function seriesPhrase(words, phrase) {
        return (' ' + words + ' ').indexOf(' ' + phrase + ' ');
    }

    function shortVideoLimit(runtimes) {
        var minutes = [].concat(runtimes || []).map(Number).filter(function (value) {
            return isFinite(value) && value > 0;
        });
        return minutes.length ? Math.min.apply(null, minutes) * 60 / 3 : 0;
    }

    function episodeUploadPart(video, shortLimit, numbers) {
        if (!(numbers || videoNumbers(video)).episode) return false;
        var title = String(video.title || '');
        var duration = Number(video.duration);
        var separated = title.split(/[|／/]/).slice(1).some(function (section) {
            var label = seriesTitleWords(section);
            if (!/^((?:часть|part) [1-9]\d{0,2}|[1-9]\d{0,2} (?:часть|part))(?: (?:из|of) \d+)?(?: \d{3,4}p| 4k)?$/
                .test(label)) return false;
            return /(?:^| )(?:часть|из|of)(?: |$)/.test(label) || shortLimit > 0 && duration > 0;
        });
        // A sufficiently long upload may be an episode whose actual name is “Part 1”.
        if (separated && (!shortLimit || !duration || duration < shortLimit * 2)) return true;
        return duration > 0 && duration < shortLimit &&
            /(?:^| )(?:\d+ (?:часть|part)|(?:часть|part) \d+)(?: |$)/.test(seriesTitleWords(title));
    }

    function prepareTitleMatcher(object) {
        var names = cardTitles(object);
        var card = object.movie || object.card || {};
        var film = object.series === false;
        var main = [object.seriesTitle, card.name, card.title, card.original_name, card.original_title]
            .filter(function (name) { return typeof name === 'string' && name.trim(); });
        var mainWords = main.map(seriesTitleWords);
        var subtitles = main.map(function (name) {
            var split = /[:：]\s*(.+)$/.exec(name);
            return split ? seriesTitleWords(split[1]) : '';
        }).filter(function (part) { return part.indexOf(' ') !== -1; });
        var prefixes = main.map(function (name) {
            return seriesTitleWords(name.split(/[:：]/)[0]);
        });
        var shortNames = film ? [] : subtitles.slice();
        if (!film && mainWords.some(function (name) { return name === 'клан сопрано' || name === 'the sopranos'; })) {
            shortNames.push('сопрано', 'sopranos');
        }
        var aliases = names.map(seriesTitleWords).filter(function (alias) {
            if (mainWords.indexOf(alias) !== -1) return true;
            return !mainWords.some(function (name, i) {
                return name !== alias && seriesPhrase(name, alias) !== -1 &&
                    (prefixes[i] === alias || alias.indexOf(' ') === -1);
            });
        }).concat(shortNames);
        var editorial = new RegExp('(?:^| )(?:' + [
            'разбор(?:а|ы|ом|ов)?', 'обзор(?:а|ы|ом|ов)?', 'анализ(?:а|ы|ом|ов)?', 'реакци(?:я|и|ю|ей|й)',
            'рекап(?:а|ы|ом|ов)?', 'пересказ(?:а|ы|ом|ов)?', 'объяснение', 'концовк[аеуи]', 'подборк[аеуи]',
            'саундтрек', 'нарезк[аеуи]', 'момент(?:а|ы|ов)?', 'ключевой эпизод', 'интересные факты',
            'чего вы не знали', 'чем закончился', 'топ [0-9]+', 'трейлер(?:а|ы|ом|ов)?', 'тизер', 'фрагмент(?:а|ы|ов)?',
            'reviews?', 'reactions?', 'recaps?', 'breakdowns?', 'explained', 'analysis', 'soundtrack', 'edit',
            'trailers?', 'teaser', 'clips?', 'прямой эфир', 'прямом эфире', 'livestream', 'live stream', 'live broadcast'
        ].join('|') + ')(?: |$)');
        var metadata = /^(?:(?:19\d{2}|20\d{2}|\d{3,4}p|4k|hd|hdr|uhd|fullhd|фильм|сериал|телесериал|шоу|кино|мультсериал|movie|series|full|tv|all episodes|все серии)\s*)*$/;
        var sequel = /^(?:(?:часть|part|chapter|глава) )?(?:(?:[2-9][0-9]{0,2}|1[0-9]{1,2})|ii|iii|iv|v|vi|vii|viii|ix|x|two|three|four|five)(?: |$)/;
        var episodeStart = /^(?:(?:19\d{2}|20\d{2}) )?(?:s\s*\d+\s*e\s*\d+|\d+x\d+|(?:сезон|сери[яи]|season|episode) +\d+|\d+ +(?:сезон|сери[яи]|season|episode))(?: |$)/;
        var cardYear = String(card.release_date || '').slice(0, 4);
        var shortLimit = shortVideoLimit(film ? card.runtime : card.episode_run_time);

        function filmSuffix(after) {
            var tail = after.replace(/^(?:(?:часть|part) )?1(?: |$)/, '');
            var translated = aliases.find(function (alias) { return seriesPhrase(tail, alias) === 0; });
            if (translated) tail = tail.slice(translated.length).trim();
            var year = /^(?:(?:фильм|movie) )?((?:19|20)\d{2})(?: |$)/.exec(tail);
            if (year) return !cardYear || year[1] === cardYear;
            return metadata.test(tail) ||
                /^(?:в хорошем качестве|полная версия|озвучка|дубляж|4к|4k|hd|full hd|uhd|(?:360|480|720|1080|1440|2160)p?)(?: |$)/.test(tail);
        }

        return function (video) {
            if (!video || typeof video.title !== 'string') return false;
            var raw = video.title.replace(/[#＃](?![0-9])([^\s#＃|/]+)/g, function (_, tag) {
                return editorial.test(seriesTitleWords(tag)) ? ' ' + tag : ' ';
            });
            var title = seriesTitleWords(raw);
            var sections = raw.split(/[|／/]|\s+[—–-]+\s+/);
            var numbers = episodeParts({title: raw, season: video.season, episode: video.episode});
            var duration = Number(video.duration);
            var splitEpisode = !film && episodeUploadPart(video, shortLimit, numbers);
            if (duration > 0 && duration < shortLimit && !splitEpisode) return false;
            var year = /[(\[](?:(?:фильм|movie)[, ]+)?((?:19|20)\d{2})[)\]]/i.exec(raw);
            if (film && cardYear && year && cardYear !== year[1]) return false;
            if (film && aliases.some(function (alias) {
                return seriesPhrase(title, alias) === 0 && sequel.test(title.slice(alias.length).trim());
            })) return false;

            return aliases.some(function (alias) {
                var index = seriesPhrase(title, alias);
                if (index < 0) return false;
                var before = title.slice(0, index).trim();
                var after = title.slice(index + alias.length).trim();
                var reduced = raw.replace(/«([^»]*)»|“([^”]*)”|‘([^’]*)’|"([^"]*)"/g, function (quote, a, b, c, d) {
                    var words = seriesTitleWords(a || b || c || d || '');
                    return words && (seriesPhrase(alias, words) >= 0 || seriesPhrase(words, alias) >= 0) ? quote : ' ';
                });
                var context = seriesTitleWords(reduced);
                var position = seriesPhrase(context, alias);
                var left = position < 0 ? context : context.slice(0, position).trim();
                var right = position < 0 ? '' : context.slice(position + alias.length).trim();
                if (editorial.test(left + ' ' + right) || /(?:^| )(?:почему|why|как снимали|how they made)(?: |$)/.test(left)) {
                    return false;
                }
                if (/(?:^| )прямой эфир телеканал[а-я]*(?: |$)/.test(title)) return false;
                if (film && (sequel.test(after) || !filmSuffix(after) || !metadata.test(before) && !aliases.some(function (other) {
                    return seriesPhrase(before, other) !== -1;
                }))) return false;

                var firstTitle = sections.findIndex(function (section) {
                    return seriesPhrase(seriesTitleWords(section), alias) !== -1;
                });
                if (firstTitle > 0 && sections.slice(0, firstTitle).some(function (section) {
                    var parts = episodeParts({title: section});
                    var remainder = seriesTitleWords(parts.remaining);
                    return (film || parts.season || parts.episode) && !metadata.test(remainder) &&
                        !aliases.some(function (other) { return seriesPhrase(remainder, other) !== -1; });
                })) return false;

                if (alias.indexOf(' ') !== -1 && shortNames.indexOf(alias) === -1) return true;
                var leading = episodeParts({title: before});
                var lead = seriesTitleWords(leading.remaining);
                var sectionTitle = firstTitle >= 0 && seriesTitleWords(sections[firstTitle]) === alias;
                return metadata.test(lead) && (metadata.test(after) || !film && (numbers.episode || numbers.season) &&
                    (sectionTitle || episodeStart.test(after) || leading.season || leading.episode));
            });
        };
    }

    var watchedStorage = 'showoff_watched';
    var nativeWatch;
    var playbackObserved = false;

    function watchedProfile() {
        var account = Lampa.Storage.get('account', {});
        var profile = account && account.profile;
        return watchedStorage + (profile && profile.id ? '_' + encodeURIComponent(profile.id) : '');
    }

    function setWatched(watch, watched) {
        var entries = Lampa.Storage.get(watch.storage, {}) || {};
        if (!!entries[watch.key] === watched) return;
        if (watched) entries[watch.key] = true;
        else delete entries[watch.key];
        Lampa.Storage.set(watch.storage, entries);
    }

    function resumeStorage(profile) {
        return 'showoff_resume' + profile.slice(watchedStorage.length);
    }

    function resumeEntries(storage) {
        var entries = Lampa.Storage.get(storage, {});
        return entries && typeof entries === 'object' && !Array.isArray(entries) ? entries : {};
    }

    function cardResumePoint(movie, source) {
        if (!movie || !movie.id || movie.adult || movie.media_type === 'movie') return null;
        var catalog = movie.source || source || 'tmdb';
        var profile = watchedProfile();
        var key = JSON.stringify([catalog, String(movie.id)]);
        var point = resumeEntries(resumeStorage(profile))[key];
        if (!point || !point.id || !positiveInt(point.season) || !positiveInt(point.episode) ||
                !sources.some(function (provider) { return provider.id === point.source; })) return null;
        var preference = Lampa.Storage.get('showoff_preferred_source', 'all');
        if (preference !== point.source && sources.some(function (provider) { return provider.id === preference; })) return null;
        var season = positiveInt(point.season), episode = positiveInt(point.episode);
        var watched = Lampa.Storage.get(profile, {}) || {};
        if (watched[JSON.stringify([[catalog, movie.id], season, episode])]) return null;
        if (!matchesExactEpisode(point, season, episode, shortVideoLimit(movie.episode_run_time)) ||
                !prepareTitleMatcher({movie: movie, source: catalog, series: true})(point)) return null;
        return {season: season, episode: episode};
    }

    function rememberPlayback(point) {
        if (!point) return;
        var entries = resumeEntries(point.storage);
        var previous = entries[point.key];
        if (previous && previous.season === point.season && previous.episode === point.episode &&
                previous.source === point.source && previous.id === point.id && previous.title === point.title) return;
        entries[point.key] = {season: point.season, episode: point.episode, source: point.source, id: point.id, title: point.title};
        Lampa.Storage.set(point.storage, entries);
    }

    function reachedEnd(time, duration) {
        return isFinite(time) && isFinite(duration) && duration > 0 && time / duration >= 0.9;
    }

    function nextUnwatchedEpisode(entries, saved, seen) {
        return entries.filter(function (entry) {
            if (entry.part || !entry.season || !entry.number) return false;
            if (entry.season < saved.season || entry.season === saved.season && entry.number <= saved.episode) return false;
            if (entry.source.id === saved.source && String(entry.video.id) === saved.id) return false;
            return !seen(entry);
        }).sort(function (a, b) {
            return a.season - b.season || a.number - b.number ||
                Number(b.source.id === saved.source) - Number(a.source.id === saved.source);
        })[0];
    }

    function observePlayback() {
        if (playbackObserved) return;
        playbackObserved = true;
        var playerEvents = Lampa.Player.listener;
        if (playerEvents) {
            playerEvents.follow('external', function (data) {
                nativeWatch = data.showoffNativeWatch || null;
                rememberPlayback(data.showoffResume);
            });
            playerEvents.follow('start', function (data) {
                nativeWatch = null;
                var videoEvents = Lampa.PlayerVideo && Lampa.PlayerVideo.listener;
                if (!videoEvents || (!data.showoffWatch && !data.showoffResume)) return;
                var confirmed = false;
                function remember() {
                    if (confirmed) return;
                    confirmed = true;
                    rememberPlayback(data.showoffResume);
                }
                function progress(event) {
                    if (event.current > 0) remember();
                    if (data.showoffWatch && reachedEnd(event.current, event.duration)) setWatched(data.showoffWatch, true);
                }
                function complete() {
                    remember();
                    if (data.showoffWatch) setWatched(data.showoffWatch, true);
                }
                function detach() {
                    videoEvents.remove('play', remember);
                    videoEvents.remove('timeupdate', progress);
                    videoEvents.remove('ended', complete);
                    playerEvents.remove('destroy', detach);
                }
                videoEvents.follow('play', remember);
                videoEvents.follow('timeupdate', progress);
                videoEvents.follow('ended', complete);
                playerEvents.follow('destroy', detach);
            });
        }
        if (Lampa.Timeline && Lampa.Timeline.listener) Lampa.Timeline.listener.follow('update', function (event) {
            var data = event.data;
            var entry = nativeWatch && data && nativeWatch.entries[data.hash];
            if (!entry || !data.road) return;
            var road = data.road;
            // Android can report guessed completion for episodes skipped in its playlist.
            if (isFinite(road.time) && isFinite(road.duration) && road.time > 0 && road.duration > 0) rememberPlayback(entry.resume);
            var ended = nativeWatch.single && road.percent === 100 && road.time === 0 && road.duration === 0;
            if (ended || reachedEnd(road.time, road.duration)) setWatched(entry.watch, true);
        });
    }

    function providerRequest(path, params, done, failed) {
        var server = direct ? serverUrl() : base;
        var xhr = direct && !server ? directRequest(path, params) :
            $.ajax({url: server + path, data: params, dataType: 'json', timeout: 30000});
        xhr.done(function (data) {
            if (data.path) data.url = server + data.path;
            done(data);
        }).fail(function (response, reason) {
            if (reason === 'abort') return;
            var detail = response.responseJSON;
            failed(detail && detail.error || 'Сервер Showoff недоступен. Проверьте подключение.',
                !detail || detail.retryable !== false, detail && detail.code);
        });
        return xhr;
    }

    function ResultList(object) {
        var matchesTitle = prepareTitleMatcher(object);
        var queryNames = cardTitles(object, ['RU', 'EN', 'US', 'GB', 'CA', 'AU', 'NZ']);
        var episodeShortLimit = shortVideoLimit((object.movie || object.card || {}).episode_run_time);
        var searchTitle = object.seriesTitle || queryNames[0] || object.search;
        var alternateTitle = queryNames.filter(function (name) {
            return queryKey(name) !== queryKey(searchTitle);
        }).sort(function (a, b) {
            var russian = /[а-яё]/i.test(searchTitle);
            return Number(/[а-яё]/i.test(a) === russian) - Number(/[а-яё]/i.test(b) === russian);
        })[0];
        var screen = this;
        // A title entered in Lumen has no catalog card. Use Explorer's full-width results variant.
        var explorerOptions = object.movie || object.card ? object :
            Object.assign({}, object, {params: Object.assign({}, object.params, {noinfo: true})});
        var explorer = new Lampa.Explorer(explorerOptions);
        var scroll = new Lampa.Scroll({mask: true, over: true});
        var pending = [];
        var lastFocus;
        var programmaticFocus = false;
        var autoResumeFocus = true;
        var playRequest;
        var qualityRequest;
        var closed = false;
        var series = !!object.series;
        var seriesView = 'seasons';
        var listGeneration = 0;
        var listRequests = [];
        var initialResults = {};
        var initialErrors = {};
        var initialLoading = {};
        var foundSeasons = {};
        var chooserFocus;
        var contextEpisode;
        var seasonGroup;
        var resumeButton;
        var resumeEntry;
        var resumeResults;
        var viewProfile;

        function seriesKey() {
            var card = object.movie || {};
            var catalog = card.source || object.source || 'tmdb';
            if (card.id) return JSON.stringify([catalog, String(card.id)]);
            var title = $.trim(String(card.original_name || object.seriesTitle || card.name || object.search || '')).toLowerCase();
            return title ? JSON.stringify([catalog, title, String(card.first_air_date || '').slice(0, 4)]) : '';
        }

        function savedResume() {
            var saved = resumeEntries(resumeStorage(watchedProfile()))[seriesKey()];
            if (saved && saved.id && (!matchesTitle(saved) || episodeUploadPart(saved, episodeShortLimit))) return null;
            return saved;
        }

        function resumePoint(entry, profile) {
            if (!series || !entry || entry.part || !entry.video || !entry.source || !entry.video.id) return null;
            var key = seriesKey();
            if (!key) return null;
            var season = positiveInt(entry.season);
            var number = positiveInt(entry.number);
            if (!season && entry.group) {
                // An unnumbered search result belongs to this screen, but has no verified episode identity.
                season = positiveInt(entry.group.season);
                number = 0;
            }
            return {storage: resumeStorage(profile), key: key, season: season, episode: number,
                source: entry.source.id, id: String(entry.video.id), title: String(entry.video.title || entry.label || '')};
        }

        function rememberSeason(n) {
            var key = seriesKey();
            if (!key) return;
            var saved = savedResume();
            if (saved && saved.id) return;
            rememberPlayback({storage: resumeStorage(watchedProfile()), key: key, season: n, episode: 0, id: '', source: '', title: ''});
        }

        function openSavedSeries() {
            viewProfile = watchedProfile();
            var saved = savedResume();
            if (object.season > 0) openSeason(object.season, object.episode);
            else if (saved && positiveInt(saved.season)) openSeason(positiveInt(saved.season));
            else {
                var resumeUnknown = saved && saved.id && selectedSources().some(function (source) { return source.id === saved.source; });
                showInitialView(resumeUnknown ? 'unknown' : 'seasons');
            }
        }

        function preferredQuality() {
            var value = String(Lampa.Storage.get('showoff_preferred_quality', 'auto'));
            return /^[1-9]\d{0,4}$/.test(value) ? value : 'auto';
        }

        function setPreferredQuality(value) {
            value = String(value);
            if (value !== 'auto' && !/^[1-9]\d{0,4}$/.test(value)) return;
            Lampa.Storage.set('showoff_preferred_quality', value);
            updateFilterButton();
        }

        function preferredSource() {
            var value = Lampa.Storage.get('showoff_preferred_source', 'all');
            return sources.some(function (source) { return source.id === value; }) ? value : 'all';
        }

        function selectedSources() {
            var id = preferredSource();
            return id === 'all' ? sources : sources.filter(function (source) { return source.id === id; });
        }

        function setPreferredSource(id) {
            if (id === preferredSource() || id !== 'all' && !sources.some(function (source) { return source.id === id; })) return;
            Lampa.Storage.set('showoff_preferred_source', id);
            updateFilterButton();
            if (!series) showMovies();
            else if (seriesView === 'season') openSeason(chooserFocus, contextEpisode);
            else showInitialView(seriesView);
        }

        function current() {
            var active = Lampa.Activity.active();
            return !closed && active && active.activity === screen.activity;
        }

        function request(path, params, done, failed) {
            var xhr = providerRequest(path, params, function (data) {
                if (!closed) done(data);
            }, function (message, retryable, code) {
                if (!closed) failed(message, retryable, code);
            });
            pending.push(xhr);
            xhr.always(function () {
                var index = pending.indexOf(xhr);
                if (index >= 0) pending.splice(index, 1);
            });
            return xhr;
        }

        var filterButton;
        var filterReturn = 'content';

        function sourceName(value) {
            var source = sources.filter(function (item) { return item.id === value; })[0];
            return source ? source.name : 'Все источники';
        }

        function qualityName(value) {
            return value === 'auto' ? 'Авто' : value + 'p';
        }

        function updateFilterButton() {
            if (filterButton) filterButton.text('Параметры · ' + sourceName(preferredSource()) + ' · ' + qualityName(preferredQuality()));
        }

        function closeFilterMenu() {
            if (current()) Lampa.Controller.toggle(filterReturn);
        }

        function showSideMenu(options) {
            var panel = Lampa.Select.render && Lampa.Select.render(true);
            function clear() { if (panel && panel.classList) panel.classList.remove('showoff-side-menu'); }
            if (!selectStyleBound && panel && panel.classList && Lampa.Select.listener) {
                selectStyleBound = true;
                Lampa.Select.listener.follow('preshow', function (event) {
                    panel.classList.toggle('showoff-side-menu', !!(event.active && event.active.showoffSideMenu));
                });
                Lampa.Select.listener.follow('hide', clear);
            }
            options.showoffSideMenu = true;
            var select = options.onSelect;
            var back = options.onBack;
            options.onSelect = function (item) { clear(); if (select) select(item); };
            options.onBack = function () { clear(); if (back) back(); };
            if (panel && panel.classList) panel.classList.add('showoff-side-menu');
            Lampa.Select.show(options);
        }

        function showFilterChoice(kind) {
            var isSource = kind === 'source';
            var value = isSource ? preferredSource() : preferredQuality();
            var values = isSource ? ['all', 'rutube', 'vk'] : ['auto', '144', '240', '360', '480', '720', '1080', '1440', '2160'];
            if (!isSource && values.indexOf(value) < 0) values.push(value);
            showSideMenu({
                title: isSource ? 'Источник' : 'Качество',
                items: values.map(function (item) {
                    return {title: isSource ? sourceName(item) : qualityName(item), value: item, selected: item === value};
                }),
                onSelect: function (item) {
                    if (isSource) setPreferredSource(item.value);
                    else setPreferredQuality(item.value);
                    if (current()) showFilterMenu();
                },
                onBack: function () { if (current()) showFilterMenu(); }
            });
        }

        function resultStillVisible(node) {
            return !!node && $.contains(scroll.render()[0], node);
        }

        function showFilterMenu() {
            var items = [
                {title: 'Источник: ' + sourceName(preferredSource()), value: 'source'},
                {title: 'Качество: ' + qualityName(preferredQuality()), value: 'quality'}
            ];
            var seasons = series ? availableSeasons() : [];
            if (seasons.length) items.unshift({
                title: seriesView === 'season' ? 'Сезон: ' + chooserFocus : 'Сезон', value: 'season'
            });
            var origin = lastFocus;
            var context = resultStillVisible(origin) && $(origin).data('showoff-menu');
            if (context) {
                items.push({title: context.title, separator: true});
                items = items.concat(context.items());
            }
            showSideMenu({
                title: 'Параметры Showoff',
                items: items,
                onSelect: function (item) {
                    if (!current()) return;
                    if (item.run) {
                        if (!resultStillVisible(origin)) return showFilterMenu();
                        Lampa.Controller.toggle('content');
                        item.run();
                    } else if (item.value === 'season') showSeasonChoice();
                    else showFilterChoice(item.value);
                },
                onBack: closeFilterMenu
            });
        }

        function showSeasonChoice() {
            showSideMenu({
                title: 'Сезон',
                items: availableSeasons().map(function (number) {
                    return {title: 'Сезон ' + number, number: number, selected: seriesView === 'season' && number === chooserFocus};
                }),
                onSelect: function (item) {
                    if (!current()) return;
                    if (seriesView !== 'season' || item.number !== chooserFocus || contextEpisode) {
                        openSeason(item.number);
                    }
                    Lampa.Controller.toggle('content');
                },
                onBack: function () { if (current()) showFilterMenu(); }
            });
        }

        function openFilterMenu() {
            if (!current()) return;
            filterReturn = Lampa.Controller.enabled().name === 'showoff-filter-head' ? 'showoff-filter-head' : 'content';
            showFilterMenu();
        }

        function initFilterButton() {
            filterButton = $('<div class="simple-button simple-button--filter selector showoff-filter-button" aria-label="Открыть параметры Showoff"></div>');
            filterButton.on('hover:enter', function () {
                if (!current()) return;
                filterReturn = 'showoff-filter-head';
                showFilterMenu();
            });
            explorer.appendHead(filterButton);
            updateFilterButton();
        }

        function focusList() {
            var list = scroll.render();
            Lampa.Controller.collectionSet(list);
            var focus = resultStillVisible(lastFocus) ? lastFocus : false;
            programmaticFocus = true;
            try { Lampa.Controller.collectionFocus(focus, list); }
            finally { programmaticFocus = false; }
        }

        function refreshFocus() {
            if (current() && Lampa.Controller.enabled().name === 'content') focusList();
        }

        function row(title, details, enter) {
            var item = $('<div class="torrent-item selector"><div class="torrent-item__title"></div>' +
                '<div class="torrent-item__details"></div></div>');
            item.find('.torrent-item__title').text(title);
            item.find('.torrent-item__details').text(details);
            item.on('hover:focus', function () {
                if (!programmaticFocus) autoResumeFocus = false;
                lastFocus = this;
                scroll.update(item, true);
            }).on('hover:enter', enter);
            return item;
        }

        function duration(seconds) {
            var minutes = Math.floor(seconds / 60);
            if (minutes >= 60) return Math.floor(minutes / 60) + ' ч ' + minutes % 60 + ' мин';
            return minutes ? minutes + ' мин' : Math.floor(seconds) + ' с';
        }

        function episodeEntry(source, video, group, numbers) {
            numbers = numbers || videoNumbers(video);
            var part = series && episodeUploadPart(video, episodeShortLimit, numbers);
            return {source: source, video: video, season: numbers.season, part: part, group: group || null,
                number: part || numbers.end ? null : numbers.episode};
        }

        function watchKey(episode) {
            if (!series || !episode) return;
            if (!episode.part && episode.season && episode.number) {
                var card = object.movie || {};
                var show = card.id ? [card.source || object.source || 'tmdb', card.id] :
                    $.trim(String(object.seriesTitle || object.search || '')).toLowerCase();
                return JSON.stringify([show, episode.season, episode.number]);
            }
            return JSON.stringify([episode.source.id, episode.video.id]);
        }

        function watched(key) {
            var entries = Lampa.Storage.get(watchedProfile(), {}) || {};
            return !!entries[key];
        }

        function registerEpisodeRow(episode, item, update) {
            var key = watchKey(episode);
            if (!key) return;
            item.attr('data-showoff-watch', key).data('showoff-watch-update', update);
            update(watched(key));
        }

        function searchResumeSeason(group, n, visibleSources) {
            var lookup = group.lookups[n] = {pending: visibleSources.length, results: {}, entries: []};
            visibleSources.forEach(function (source) {
                searchByTitle(source, n, 0, function (error, items) {
                    lookup.results[source.id] = {error: error, items: items};
                    lookup.failed = lookup.failed || Boolean(error);
                    seasonVideos(source, n, items).forEach(function (video) {
                        var entry = episodeEntry(source, video);
                        if (entry.season === n && entry.number) lookup.entries.push(entry);
                    });
                    lookup.pending--;
                    refreshResume();
                    refreshFocus();
                });
            });
            return lookup;
        }

        function resumeAfterWatched(saved, visibleSources) {
            var searching = {status: 'Ищем следующую серию…'};
            if (!saved.season || !saved.episode || !seasonGroup) {
                return {status: 'Следующая серия не определена', details: 'Номер просмотренной серии неизвестен.'};
            }
            function seen(entry) { return watched(watchKey(entry)); }
            var group = seasonGroup;
            if (visibleSources.some(function (source) { return group.searching[source.id]; })) return searching;
            if (!contextEpisode) {
                var next = nextUnwatchedEpisode(group.entries, saved, seen);
                if (next) return {entry: next};
                if (visibleSources.some(function (source) { return group.failures[source.id]; })) {
                    return {status: 'Не удалось проверить следующие серии', details: 'Повторите поиск сезона.'};
                }
            }
            if (visibleSources.some(function (source) { return initialLoading[source.id]; })) return searching;
            var seasons = availableSeasons().filter(function (season) {
                return contextEpisode ? season >= saved.season : season > saved.season;
            });
            for (var i = 0; i < seasons.length; i++) {
                var n = seasons[i];
                var lookup = group.lookups[n] || searchResumeSeason(group, n, visibleSources);
                if (lookup.pending) return searching;
                var entry = nextUnwatchedEpisode(lookup.entries, saved, seen);
                if (entry) return {entry: entry, results: lookup.results};
                if (lookup.failed) return {status: 'Не удалось проверить сезон ' + n, details: 'Откройте сезон, чтобы повторить поиск.'};
            }
            return {status: 'Следующая серия не найдена', details: 'В результатах поиска по выбранным источникам.'};
        }

        function startResume() {
            var entry = resumeEntry;
            if (!entry || !current() || playRequest) return;
            var item = resumeButton;
            if (resumeResults) {
                openSeason(entry.season, 0, resumeResults);
                var match = seasonGroup.entries.find(function (result) {
                    return result.source.id === entry.source.id && String(result.video.id) === String(entry.video.id);
                });
                if (!match) return;
                entry = match;
                item = entry.item;
                lastFocus = item[0];
                refreshFocus();
            }
            play(entry.source, entry.video, item, null, entry);
        }

        function refreshResume() {
            // A directly selected episode must not offer a stale upload or jump to the next episode.
            if (contextEpisode) {
                if (resumeButton) resumeButton.remove();
                resumeButton = resumeEntry = resumeResults = null;
                return;
            }
            var saved = savedResume();
            var season = seriesView === 'season' ? chooserFocus : 0;
            var show = seriesView !== 'seasons' && saved && saved.id && saved.season === season &&
                (!contextEpisode || contextEpisode === saved.episode);
            var visibleSources = selectedSources();
            var source = show && visibleSources.filter(function (s) { return s.id === saved.source; })[0];
            var match = show && seasonGroup && seasonGroup.entries.filter(function (entry) {
                return entry.number === saved.episode && (!source || entry.source.id === source.id && String(entry.video.id) === saved.id);
            })[0];
            var savedEntry = show && {source: source || {id: saved.source}, video: {id: saved.id, title: saved.title}, season: season,
                number: saved.episode, label: saved.title, group: seasonGroup};
            var next = savedEntry && watched(watchKey(savedEntry)) ? resumeAfterWatched(saved, visibleSources) : null;
            if (!next && !source && !match) {
                if (resumeButton) resumeButton.remove();
                resumeButton = resumeEntry = resumeResults = null;
                return;
            }
            if (!resumeButton || !$.contains(scroll.body()[0], resumeButton[0])) {
                resumeButton = row('', '', startResume).addClass('showoff-resume');
                scroll.body().prepend(resumeButton);
            }
            resumeEntry = next ? next.entry : match || savedEntry;
            resumeResults = next && next.results;
            resumeButton.toggleClass('selector', Boolean(resumeEntry));
            if (!resumeEntry) {
                if (lastFocus === resumeButton[0]) lastFocus = null;
                resumeButton.find('.torrent-item__title').text(next.status);
                resumeButton.find('.torrent-item__details').text(next.details || '');
                return;
            }
            if (!resumeEntry.item && !resumeResults) resumeEntry.item = resumeButton;
            if (autoResumeFocus || !lastFocus) lastFocus = resumeButton[0];
            var location = [];
            if (resumeEntry.season) location.push('сезон ' + resumeEntry.season);
            if (resumeEntry.number) location.push('серия ' + resumeEntry.number);
            resumeButton.find('.torrent-item__title').text('Продолжить' + (location.length ? ' · ' + location.join(', ') : ''));
            resumeButton.find('.torrent-item__details').text(resumeEntry.source.name + ' · ' + resumeEntry.video.title);
        }

        function refreshWatched(event) {
            if (event.name === resumeStorage(watchedProfile())) {
                refreshResume();
                refreshFocus();
                return;
            }
            if (event.name === 'account' && viewProfile !== watchedProfile() && current()) openSavedSeries();
            if (event.name !== watchedProfile() && event.name !== 'account') return;
            scroll.body().find('[data-showoff-watch]').each(function () {
                var item = $(this);
                item.data('showoff-watch-update')(watched(item.attr('data-showoff-watch')));
            });
            refreshResume();
            refreshFocus();
        }

        function episodeChoices(episode) {
            if (!episode || episode.part || !episode.group || !episode.season || !episode.number) return [];
            var choices = {};
            episode.group.entries.forEach(function (entry) {
                if (entry.part || entry.season !== episode.season || !entry.number) return;
                var videos = choices[entry.number] || (choices[entry.number] = []);
                if (videos.some(function (video) {
                    return video.source.id === entry.source.id && video.video.id === entry.video.id;
                })) return;
                if (entry.source.id === episode.source.id && videos[0] && videos[0].source.id !== entry.source.id) {
                    videos.unshift(entry);
                } else videos.push(entry);
            });
            choices[episode.number] = [episode].concat((choices[episode.number] || []).filter(function (entry) {
                return entry.source.id !== episode.source.id || entry.video.id !== episode.video.id;
            }));
            return Object.keys(choices).map(Number).sort(function (a, b) { return a - b; }).map(function (number) { return choices[number]; });
        }

        function episodeActions(source, video, episode) {
            var key = watchKey(episode);
            if (!key) return [];
            var alreadyWatched = watched(key);
            var actions = [{title: alreadyWatched ? 'Снять отметку о просмотре' : 'Отметить как просмотренное', run: function () {
                setWatched({storage: watchedProfile(), key: key}, !alreadyWatched);
            }}];
            var choices = episodeChoices(episode);
            var position = choices.findIndex(function (choice) { return choice[0] === episode; });
            if (position < 0) return actions;
            [choices[position - 1], choices[position + 1]].forEach(function (choice, direction) {
                if (!choice) return;
                var entry = choice[0];
                actions.push({title: (direction ? 'Следующая серия · ' : 'Предыдущая серия · ') + entry.number, run: function () {
                    if (!current() || playRequest) return;
                    lastFocus = entry.item[0];
                    refreshFocus();
                    play(entry.source, entry.video, entry.item, null, entry);
                }});
            });
            return actions;
        }

        function beginPlayback(item) {
            var details = item.find('.torrent-item__details');
            var previous = details.text();
            var requests = [];
            var playback = {
                finish: function () {
                    if (playRequest !== playback) return false;
                    playRequest = null;
                    if (playback.onFinish) playback.onFinish();
                    requests.slice().forEach(function (xhr) { if (xhr.state() === 'pending') xhr.abort(); });
                    if (!closed) details.text(previous);
                    return true;
                },
                get: function (params, done, failed) {
                    if (playRequest !== playback) return;
                    var xhr = request('/play', params, function (data) {
                        if (playRequest !== playback) return;
                        if (httpUrl(data.url)) done(data);
                        else failed(noStream);
                    }, function (message, retryable, code) {
                        if (playRequest === playback) failed(message, code);
                    });
                    if (playRequest === playback) requests.push(xhr);
                    xhr.always(function () {
                        var index = requests.indexOf(xhr);
                        if (index >= 0) requests.splice(index, 1);
                    });
                }
            };
            playback.abort = playback.finish;
            playRequest = playback;
            details.text('Открываем видео…');
            return playback;
        }

        function resolveEpisode(playback, choice, quality, done, failed) {
            if (quality === 'auto') choice = choice.filter(function (entry, index) {
                return choice.findIndex(function (copy) { return copy.source.id === entry.source.id; }) === index;
            });
            var attempts = choice.map(function (entry) { return {entry: entry, quality: quality}; });
            function resolve(message) {
                if (!attempts.length) return failed(message);
                var attempt = attempts.shift();
                var entry = attempt.entry;
                var params = {source: entry.source.id, id: entry.video.id, quality: attempt.quality};
                playback.get(params, function (data) { done(entry, data); }, function (error, code) {
                    if (attempt.quality !== 'auto' && code === 'quality_unavailable') {
                        attempts.push({entry: entry, quality: 'auto'});
                    }
                    resolve(error);
                });
            }
            resolve(noStream);
        }

        function playerItem(entry, data) {
            // Lampa substitutes playlist titles into HTML using String.replace.
            var title = String(entry.label || entry.video.title || '').replace(/</g, '＜')
                .replace(/\{(?=@?[\w-]+\})/g, '｛').replace(/\$(?=[$&'`])/g, '＄');
            var playable = {url: data.url, title: title};
            if (data.hls_type) playable.hls_type = data.hls_type;
            if (entry.season && entry.number) {
                playable.season = entry.season;
                playable.episode = entry.number;
            }
            return playable;
        }

        function forceAndroid(data) {
            return (data.hls_type === 'native' || data.native_player) && Lampa.Platform.is('android') &&
                window.AndroidJS && typeof window.AndroidJS.openPlayer === 'function' && Lampa.Player.runas;
        }

        function launchPlayer(first, playlist, android, force) {
            if (playlist.length > 1) first.playlist = playlist;
            if (force) Lampa.Player.runas('android');
            try {
                Lampa.Player.play(first);
                if (Lampa.Player.playlist) Lampa.Player.playlist(playlist);
                if (android && !Lampa.Player.listener) {
                    nativeWatch = first.showoffNativeWatch;
                    rememberPlayback(first.showoffResume);
                }
            } finally {
                if (force) Lampa.Player.runas('');
            }
        }

        function trackPlayable(playable, entry, profile) {
            playable.showoffResume = resumePoint(entry, profile);
            var key = watchKey(entry);
            if (!key) return;
            playable.showoffWatch = {storage: profile, key: key};
            if (!Lampa.Timeline || !Lampa.Timeline.view || !Lampa.Utils || !Lampa.Utils.hash) return;
            var timeline = Lampa.Timeline.view(Lampa.Utils.hash('showoff:' + profile + ':' + key));
            if (timeline.percent >= 90 || reachedEnd(timeline.time, timeline.duration)) {
                timeline.time = timeline.duration = timeline.percent = 0;
            }
            playable.timeline = timeline;
        }

        function watchNative(entries, profile, selected, copy) {
            var tracking = {entries: {}, single: entries.length === 1};
            entries.forEach(function (entry) {
                var playable = entry.playable;
                trackPlayable(playable, entry.episode, profile);
                var point = playable.showoffResume;
                if (point) playable.callback = function () {
                    if (nativeWatch === tracking) rememberPlayback(point);
                };
                var timeline = playable.timeline;
                if (!timeline) return;
                tracking.entries[timeline.hash] = {watch: playable.showoffWatch, resume: point};
                // Lampa refreshes the native timeline from storage just before serializing it.
                timeline.toJSON = function () {
                    var completed = timeline.percent >= 90 || reachedEnd(timeline.time, timeline.duration);
                    return {hash: timeline.hash, profile: timeline.profile, time: completed ? 0 : timeline.time,
                        duration: completed ? 0 : timeline.duration, percent: completed ? 0 : timeline.percent};
                };
            });
            var launch = copy ? $.extend({}, selected) : selected;
            Object.defineProperty(launch, 'showoffNativeWatch', {value: tracking, configurable: true});
            return launch;
        }

        function prepareNative(playback, episode, resolved, first, choices, profile, quality, launch) {
            var position = choices.findIndex(function (choice) { return choice[0] === episode; });
            var initial = {episode: resolved, playable: first};
            var entries = [null, initial, null];
            var neighbours = position >= 0 && Lampa.Storage.field('playlist_next') ?
                [choices[position - 1], null, choices[position + 1]] : [];
            var remaining = neighbours.filter(Boolean).length;
            var timer;

            function ready() {
                if (!playback.finish() || !current() || Lampa.Controller.enabled().name !== 'content') return;
                var readyEntries = entries.filter(function (entry) {
                    return entry && (entry === initial || entry.playable.url !== first.url);
                });
                // Keep the Android launch object outside its own playlist.
                var player = watchNative(readyEntries, profile, first, true);
                launch(player, readyEntries.map(function (entry) { return entry.playable; }));
            }

            if (!remaining) return ready();
            timer = setTimeout(ready, 3500);
            playback.onFinish = function () { clearTimeout(timer); };
            neighbours.forEach(function (choice, index) {
                if (!choice) return;
                function finish() { if (!--remaining) ready(); }
                resolveEpisode(playback, choice, quality, function (entry, data) {
                    entries[index] = {episode: entry, playable: playerItem(entry, data)};
                    finish();
                }, finish);
            });
        }

        function webPlaylist(episode, first, choices, profile, quality) {
            var last, reloadLast;
            return choices.map(function (choice) {
                var entry = choice[0];
                var playable = playerItem(entry, {});

                function reload() {
                    playable.url = resolve;
                    delete playable.hls_type;
                    delete playable.launch_player;
                    delete playable.timeline;
                    delete playable.callback;
                    delete playable.showoffNativeWatch;
                    delete playable.showoffResume;
                    delete playable.showoffWatch;
                }

                function resolve(switchItem) {
                    if (closed || playRequest) return;
                    var playback = beginPlayback(entry.item);
                    var events = Lampa.Player.listener;
                    playback.onFinish = function () { events.remove('destroy', playback.abort); };
                    events.follow('destroy', playback.abort);
                    resolveEpisode(playback, choice, quality, function (next, data) {
                        playback.finish();
                        if (closed || !Lampa.Player.opened()) return;
                        var reloadPrevious = last !== playable && reloadLast;
                        last = playable;
                        reloadLast = reload;
                        $.extend(playable, playerItem(next, data));
                        if (forceAndroid(data)) {
                            playable.launch_player = 'android';
                            watchNative([{episode: next, playable: playable}], profile, playable);
                        } else trackPlayable(playable, next, profile);
                        switchItem();
                        if (reloadPrevious) reloadPrevious();
                    }, function (message) {
                        playback.finish();
                        if (closed || !Lampa.Player.opened()) return;
                        // Lampa releases the pending playlist selection when the player closes.
                        Lampa.Player.close();
                        Lampa.Noty.show(message);
                    });
                }

                if (entry === episode) {
                    $.extend(playable, first);
                    last = playable;
                    reloadLast = reload;
                } else reload();
                return playable;
            });
        }

        function play(source, video, item, quality, episode) {
            if (playRequest || !current()) return;
            var playback = beginPlayback(item);
            var entry = episode || {source: source, video: video};
            var profile = watchedProfile();
            var selected = episodeChoices(episode).find(function (choice) { return choice[0] === episode; }) || [entry];
            quality = quality || preferredQuality();
            resolveEpisode(playback, selected, quality, function (resolved, data) {
                if (!current() || Lampa.Controller.enabled().name !== 'content') return playback.finish();
                var first = playerItem(resolved, data);
                var choices = episodeChoices(episode);
                var force = forceAndroid(data);
                var android = force || (Lampa.Platform.is('android') && Lampa.Storage.field('player') === 'android');
                observePlayback();
                if (android) {
                    prepareNative(playback, episode, resolved, first, choices, profile, quality, function (player, playlist) {
                        launchPlayer(player, playlist, true, force);
                    });
                } else {
                    playback.finish();
                    trackPlayable(first, resolved, profile);
                    var playlist = choices.length > 1 && Lampa.Player.listener && Lampa.Player.opened && Lampa.Player.close ?
                        webPlaylist(episode, first, choices, profile, quality) : [first];
                    launchPlayer(first, playlist, false, false);
                }
            }, function (message) {
                playback.finish();
                if (current()) Lampa.Noty.show(message);
            });
        }

        function search(source, section) {
            section.empty().append($('<div class="settings-param-title"></div>').text(source.name + ' · Поиск…'));
            searchByTitle(source, 0, 0, function (error, items) {
                if (error) {
                    section.empty();
                    var retry = row(source.name, error.message + (error.retryable ? ' Нажмите, чтобы повторить.' : ''), function () {
                        if (error.retryable) search(source, section);
                    });
                    section.append(error.retryable ? retry : retry.removeClass('selector'));
                    return refreshFocus();
                }
                section.empty().append($('<div class="settings-param-title"></div>').text(source.name));
                if (!items.length) {
                    section.append(row('Ничего не найдено', 'Повторить поиск', function () { search(source, section); }));
                }
                items.forEach(function (video) {
                    section.append(videoRow(source, video));
                });
                refreshFocus();
            });
        }

        function showMovies() {
            cancelListRequests();
            scroll.body().empty();
            selectedSources().forEach(function (source) {
                var section = $('<div></div>');
                scroll.append(section);
                search(source, section);
            });
        }

        function cancelListRequests() {
            cancelQuality();
            if (playRequest) playRequest.abort();
            initialLoading = {};
            listGeneration++;
            var requests = listRequests;
            listRequests = [];
            requests.forEach(function (xhr) { xhr.abort(); });
        }

        function cancelQuality() {
            if (qualityRequest) qualityRequest.abort();
            qualityRequest = null;
        }

        function showChoices(title, choices, result) {
            showSideMenu({
                title: title,
                items: choices,
                onSelect: function (choice) {
                    if (!current()) return;
                    if (!resultStillVisible(result)) return showFilterMenu();
                    Lampa.Controller.toggle('content');
                    choice.run();
                },
                onBack: function () { if (current()) showFilterMenu(); }
            });
        }

        function chooseQuality(episode, item) {
            cancelQuality();
            var origin = lastFocus;
            item.addClass('showoff-loading').attr('aria-busy', 'true');
            function stillHere() {
                return current() && Lampa.Controller.enabled().name === 'content' && lastFocus === origin &&
                    resultStillVisible(item[0]);
            }
            function choice(height) {
                var value = height ? String(height) : 'auto';
                return {title: height ? height + 'p' : 'Авто', selected: value === preferredQuality(), run: function () {
                    setPreferredQuality(value);
                    play(episode.source, episode.video, episode.item, value, episode);
                }};
            }
            var xhr = request('/qualities', {source: episode.source.id, id: episode.video.id}, function (data) {
                if (!stillHere()) return;
                var heights = (data.qualities || []).map(Number).filter(function (height, i, all) {
                    return height > 0 && height === Math.floor(height) && isFinite(height) && all.indexOf(height) === i;
                }).sort(function (a, b) { return b - a; });
                showChoices('Качество видео', [choice(0)].concat(heights.map(choice)), item[0]);
            }, function (message) { if (stillHere()) Lampa.Noty.show(message); });
            qualityRequest = xhr;
            xhr.always(function () {
                if (qualityRequest === xhr) qualityRequest = null;
                item.removeClass('showoff-loading').removeAttr('aria-busy');
            });
        }

        function videoRow(source, video, group) {
            var info = [source.name];
            if (video.author) info.push(video.author);
            if (video.duration > 0) info.push(duration(video.duration));
            var numbers = videoNumbers(video);
            var episode = episodeEntry(source, video, group, numbers);
            var label = series ? episodeLabel(video, object.seriesTitle, numbers) : video.title;
            var item = row(label, info.join(' · '), function () {
                cancelQuality();
                play(source, video, item, null, episode);
            }).addClass('showoff-video');
            episode.item = item;
            episode.label = label;
            if (group && episode.season && episode.number) group.entries.push(episode);
            var copy = $('<div class="showoff-copy"></div>').append(item.children()).appendTo(item);
            if (label !== video.title) $('<div class="showoff-original"></div>').text(video.title).insertAfter(copy.children().first());
            if (/^https:\/\//i.test(video.thumbnail || '')) {
                $(document.createElement('img')).attr({class: 'showoff-thumb', loading: 'lazy', decoding: 'async', alt: ''})
                    .one('error', function () { $(this).remove(); }).attr('src', video.thumbnail).prependTo(item);
            }
            if (series) {
                var watched = $('<div class="showoff-watched">Просмотрено</div>').appendTo(copy);
                registerEpisodeRow(episode, item, function (seen) { watched.toggle(seen); });
            }
            item.data('showoff-menu', {
                title: label,
                items: function () {
                    var choices = [{title: 'Качество этого видео', run: function () { chooseQuality(episode, item); }}];
                    return series ? choices.concat(episodeActions(source, video, episode)) : choices;
                }
            }).on('hover:long', function () {
                cancelQuality();
                lastFocus = this;
                openFilterMenu();
            });
            return $('<div class="showoff-line"></div>').append(item);
        }

        function listSearch(source, query, callback) {
            var generation = listGeneration;
            var xhr = request('/search', {source: source.id, q: query}, function (data) {
                if (generation !== listGeneration) return;
                var items = (data.items || []).filter(matchesTitle);
                if (series) {
                    var numbers = foundSeasons[source.id] || (foundSeasons[source.id] = {});
                    items.forEach(function (video) {
                        var season = videoNumbers(video).season;
                        if (season) numbers[season] = true;
                    });
                }
                callback(null, items);
            }, function (message, retryable) {
                if (generation === listGeneration) callback({message: message, retryable: retryable});
            });
            listRequests.push(xhr);
            xhr.always(function () {
                var index = listRequests.indexOf(xhr);
                if (index >= 0) listRequests.splice(index, 1);
            });
        }

        function queryKey(title) {
            return String(title || '').toLowerCase().replace(/[\s.,:;!?'"«»()–—_-]+/g, '');
        }

        function searchByTitle(source, season, episode, callback) {
            var suffix = season ? ' ' + season + ' сезон' : '';
            if (episode) suffix += ' ' + episode + ' серия';
            listSearch(source, searchTitle + suffix, function (error, items) {
                if (error || !alternateTitle || items.some(function (video) {
                    if (!season) return true;
                    if (episode) return matchesExactEpisode(video, season, episode, episodeShortLimit);
                    var numbers = videoNumbers(video);
                    return numbers.season === season && !episodeUploadPart(video, episodeShortLimit, numbers);
                })) return callback(error, items);
                listSearch(source, alternateTitle + suffix, function (otherError, others) {
                    if (otherError) return callback(items.length ? null : otherError, items);
                    var seen = Object.create(null);
                    var merged = items.concat(others).filter(function (video) {
                        if (seen[video.id]) return false;
                        seen[video.id] = true;
                        return true;
                    });
                    callback(null, merged);
                });
            });
        }

        function availableSeasons() {
            var seasons = {};
            (object.movie && object.movie.seasons || []).forEach(function (s) {
                var n = Number(s.season_number);
                if (n > 0 && isFinite(n)) seasons[n] = true;
            });
            var count = parseInt(object.movie && object.movie.number_of_seasons, 10) || 0;
            for (var i = 1; i <= count; i++) seasons[i] = true;
            if (object.season > 0) seasons[object.season] = true;
            if (seriesView === 'season') seasons[chooserFocus] = true;
            selectedSources().forEach(function (source) {
                Object.keys(foundSeasons[source.id] || {}).forEach(function (n) { seasons[n] = true; });
            });
            return Object.keys(seasons).map(Number).sort(function (a, b) { return a - b; });
        }

        function renderSeasons() {
            if (seriesView !== 'seasons') return;
            var visibleSources = selectedSources();
            var nums = availableSeasons();
            var focusedSeason = lastFocus && $(lastFocus).attr('data-showoff-season');
            if (focusedSeason) chooserFocus = Number(focusedSeason);
            scroll.body().empty();
            scroll.append($('<div class="settings-param-title"></div>').text('Выберите сезон'));
            nums.forEach(function (n) {
                var item = row('Сезон ' + n, 'Открыть результаты', function () { openSeason(n); });
                item.attr('data-showoff-season', n);
                scroll.append(item);
            });
            var unknown = visibleSources.some(function (source) {
                return (initialResults[source.id] || []).some(function (v) { return !videoNumbers(v).season; });
            });
            if (unknown) scroll.append(row('Другие видео', 'Без указанного сезона', function () { showInitialView('unknown'); }));
            visibleSources.forEach(appendInitialStatus);
            if (!nums.length && !unknown && !visibleSources.some(function (source) { return initialLoading[source.id] || initialErrors[source.id]; })) {
                scroll.append($('<div class="settings-param-title"></div>').text('Видео не найдены'));
            }
            if (chooserFocus) {
                var saved = scroll.render().find('[data-showoff-season="' + chooserFocus + '"]');
                if (saved.length) lastFocus = saved[0];
            }
            refreshFocus();
        }

        function appendInitialStatus(source) {
            if (initialLoading[source.id]) {
                scroll.append($('<div class="settings-param-title"></div>').text(source.name + ' · Поиск…'));
            } else if (initialErrors[source.id]) {
                var error = initialErrors[source.id];
                var retry = row(source.name, error.message + (error.retryable ? ' Нажмите, чтобы повторить.' : ''), function () {
                    if (error.retryable) loadInitial(source);
                });
                scroll.append(error.retryable ? retry : retry.removeClass('selector'));
            }
        }

        function renderInitialView() {
            if (seriesView === 'unknown') renderUnknown();
            else if (seriesView === 'seasons') renderSeasons();
            else {
                refreshResume();
                refreshFocus();
            }
        }

        function showInitialView(view) {
            cancelListRequests();
            seriesView = view;
            seasonGroup = null;
            contextEpisode = 0;
            resumeButton = resumeEntry = resumeResults = null;
            lastFocus = null;
            selectedSources().forEach(function (source) {
                if (!initialResults[source.id] && !initialErrors[source.id]) loadInitial(source);
            });
            renderInitialView();
        }

        function loadInitial(source) {
            initialLoading[source.id] = true;
            delete initialErrors[source.id];
            renderInitialView();
            searchByTitle(source, 0, 0, function (error, items) {
                initialLoading[source.id] = false;
                if (error) initialErrors[source.id] = error;
                else initialResults[source.id] = items;
                renderInitialView();
            });
        }

        function renderUnknown() {
            scroll.body().empty();
            refreshResume();
            var empty = !resumeButton;
            selectedSources().forEach(function (source) {
                var items = (initialResults[source.id] || []).filter(function (v) { return !videoNumbers(v).season; });
                appendInitialStatus(source);
                if (items.length || initialLoading[source.id] || initialErrors[source.id]) empty = false;
                if (!items.length) return;
                scroll.append($('<div class="settings-param-title"></div>').text(source.name + ' · Без указанного сезона'));
                items.forEach(function (v) { scroll.append(videoRow(source, v)); });
            });
            if (empty) scroll.append($('<div class="settings-param-title"></div>').text('Видео без указанного сезона не найдены'));
            refreshFocus();
        }

        function seasonVideos(source, n, items) {
            var previouslyFound = (initialResults[source.id] || []).filter(function (video) {
                return videoNumbers(video).season === n;
            });
            var seen = {};
            return previouslyFound.concat(items || []).filter(function (video) {
                var numbers = videoNumbers(video);
                if (contextEpisode && !matchesExactEpisode(video, n, contextEpisode, episodeShortLimit)) return false;
                if (numbers.season && numbers.season !== n || seen[video.id]) return false;
                seen[video.id] = true;
                return true;
            }).sort(function (a, b) {
                var x = videoNumbers(a), y = videoNumbers(b);
                var ax = x.season === n ? 0 : 1, by = y.season === n ? 0 : 1;
                return ax - by || (x.episode || Infinity) - (y.episode || Infinity);
            });
        }

        function openSeason(n, episode, results) {
            cancelListRequests();
            var visibleSources = selectedSources();
            var group = {season: n, entries: [], searching: {}, failures: {}, lookups: {}};
            visibleSources.forEach(function (source) { group.searching[source.id] = true; });
            seasonGroup = group;
            seriesView = 'season';
            autoResumeFocus = true;
            chooserFocus = n;
            contextEpisode = positiveInt(episode);
            var position = 'Сезон ' + n + (contextEpisode ? ' · Серия ' + contextEpisode : '');
            scroll.body().empty();
            lastFocus = null;
            rememberSeason(n);
            refreshResume();
            visibleSources.forEach(function (source) {
                var section = $('<div></div>');
                scroll.append(section);
                function load() {
                    group.searching[source.id] = true;
                    group.entries = group.entries.filter(function (entry) { return entry.source.id !== source.id; });
                    section.empty().append($('<div class="settings-param-title"></div>').text(source.name + ' · ' + position + ' · Поиск…'));
                    refreshResume();
                    searchByTitle(source, n, contextEpisode, render);
                }
                function render(error, items) {
                    group.searching[source.id] = false;
                    group.failures[source.id] = Boolean(error);
                    section.empty().append($('<div class="settings-param-title"></div>').text(source.name + ' · ' + position));
                    if (error) {
                        var retry = row(source.name, error.message + (error.retryable ? ' Нажмите, чтобы повторить.' : ''), load);
                        if (!error.retryable) retry.removeClass('selector');
                        section.append(retry);
                    }
                    var merged = seasonVideos(source, n, items);
                    var unknownHead = false;
                    merged.forEach(function (video) {
                        if (!videoNumbers(video).season && !unknownHead) {
                            unknownHead = true;
                            section.append($('<div class="settings-param-title"></div>').text('Без указанного сезона'));
                        }
                        section.append(videoRow(source, video, group));
                    });
                    if (!merged.length && !error) section.append(row(contextEpisode ?
                        'Серия ' + contextEpisode + ' не найдена в сезоне ' + n : 'Ничего не найдено', 'Повторить поиск', load));
                    refreshResume();
                    refreshFocus();
                }
                var result = results && results[source.id];
                if (result) render(result.error, result.items);
                else load();
                // Some cards contain only the episode that opened Showoff.
                var movie = object.movie || {};
                if (!contextEpisode && !movie.number_of_seasons && !(movie.seasons && movie.seasons.length) &&
                        !initialResults[source.id] && !initialErrors[source.id]) loadInitial(source);
            });
            refreshFocus();
        }

        this.create = function () {
            resultStyles();
            explorer.render().addClass('showoff-results');
            scroll.body().addClass('explorer-list');
            if (series && Lampa.Storage.listener) Lampa.Storage.listener.follow('change', refreshWatched);
            explorer.appendFiles(scroll.render());
            initFilterButton();
            scroll.minus(explorer.render().find('.explorer__files-head'));
            if (series) openSavedSeries();
            else showMovies();
            return this.render();
        };

        this.start = function () {
            if (series && viewProfile !== watchedProfile()) openSavedSeries();
            Lampa.Controller.add('showoff-filter-head', {
                toggle: function () {
                    var head = explorer.render().find('.explorer__files-head');
                    Lampa.Controller.collectionSet(head);
                    Lampa.Controller.collectionFocus(filterButton[0], head);
                },
                up: function () { Lampa.Controller.toggle('head'); },
                down: function () { Lampa.Controller.toggle('content'); },
                right: openFilterMenu,
                left: function () { Lampa.Controller.toggle('menu'); },
                back: function () {
                    if (object.showoffNativeEpisode) Lampa.Activity.backward();
                    else Lampa.Controller.toggle('content');
                }
            });
            Lampa.Controller.add('content', {
                toggle: focusList,
                up: function () {
                    if (Navigator.canmove('up')) Navigator.move('up');
                    else Lampa.Controller.toggle('showoff-filter-head');
                },
                down: function () { Navigator.move('down'); },
                right: openFilterMenu,
                left: function () { Lampa.Controller.toggle('menu'); },
                back: function () {
                    // A specific native episode is a depth-one detour, not a Showoff season browser.
                    if (object.showoffNativeEpisode || !series || seriesView === 'seasons') Lampa.Activity.backward();
                    else showInitialView('seasons');
                }
            });
            Lampa.Controller.toggle('content');
        };

        this.pause = this.stop = function () {
            cancelQuality();
            if (playRequest) playRequest.abort();
        };
        this.render = function (js) { return explorer.render(js); };
        this.destroy = function () {
            closed = true;
            if (series && Lampa.Storage.listener) Lampa.Storage.listener.remove('change', refreshWatched);
            cancelListRequests();
            pending.slice().forEach(function (xhr) { xhr.abort(); });
            scroll.destroy();
            explorer.destroy();
        };
    }

    var tvTitle = 'ТВ RUTUBE';
    var publicTvTitle = 'Открытые эфиры IPTV';
    var publicTvChannels = [
        {id: 'public-nhk-world', title: 'NHK World-Japan', groups: ['Япония', 'English'],
            stream: 'https://masterpl.hls.nhkworld.jp/hls/w/live/master.m3u8'},
        {id: 'public-france-24-en', title: 'France 24 English', groups: ['Франция', 'English'],
            stream: 'https://live.france24.com/hls/live/2037218/F24_EN_HI_HLS/master_5000.m3u8'}
    ];

    function openPublicTv() {
        Lampa.Activity.push({component: 'showoff_tv', title: publicTvTitle, url: '', showoffPublicTv: true});
    }


    function resultStyles() {
        if (typeof document === 'undefined' || document.getElementById('showoff-list-style')) return;
        var css = [
            '.showoff-results{--so-ink:var(--lu-ink,#f3f6f5);--so-muted:var(--lu-muted,#becacb);--so-rail:var(--lu-rail,#222b32);--so-panel:var(--lu-panel,#2b363d);--so-surface:var(--lu-surface,#354349);--so-focus:var(--lu-focus,#a9ef72);--so-onfocus:var(--lu-onfocus,#11220c);--so-edge:rgba(222,239,243,.14)}',
            '.showoff-results .explorer__files-head{margin-bottom:.55em}',
            '.showoff-results .showoff-filter-button{border-radius:.55em;background:var(--so-panel);color:var(--so-ink);box-shadow:inset 0 0 0 1px var(--so-edge);font-weight:620}',
            '.showoff-results .torrent-item{margin:0 0 .62em;padding:.68em .78em;background:var(--so-panel);color:var(--so-ink);border-radius:.68em;box-shadow:inset 0 0 0 1px var(--so-edge)}',
            '.showoff-results .torrent-item.focus,.showoff-results .torrent-item:focus-visible{background:var(--so-surface);outline:.16em solid var(--so-focus);outline-offset:-.16em}',
            '.showoff-results .torrent-item.focus:after{border-color:transparent}',
            'body .showoff-results .simple-button.showoff-filter-button.focus,body .showoff-results .simple-button.showoff-filter-button:focus-visible{background:var(--so-surface);color:var(--so-ink);box-shadow:none;outline:.15em solid var(--so-focus);outline-offset:-.15em}',
            '.showoff-results .torrent-item__title{font-weight:650;line-height:1.28}.showoff-results .torrent-item__details,.showoff-original{color:var(--so-muted);opacity:1}',
            '.showoff-results .showoff-resume{background:var(--so-surface);box-shadow:inset 0 0 0 1px var(--so-edge)}.showoff-results .showoff-resume .torrent-item__title{color:var(--so-focus)}',
            '.showoff-line{display:flex;align-items:stretch;gap:.45em;margin-bottom:.62em}',
            '.showoff-results .showoff-line>.showoff-video{display:flex;align-items:center;min-width:0;flex:1;margin:0;padding:.65em}',
            '.showoff-copy{flex:1;min-width:0}.showoff-copy .torrent-item__title{word-break:normal;overflow-wrap:break-word}',
            '.showoff-copy .torrent-item__details,.showoff-original{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
            '.showoff-original{font-size:.87em;margin-top:.18em}.showoff-watched{font-weight:620;margin-top:.25em;color:var(--so-focus)}',
            '.showoff-thumb{width:7.2em;height:4.05em;object-fit:cover;flex:none;border-radius:.42em;margin-right:.8em}',
            '.showoff-results .showoff-loading .showoff-copy{opacity:.65}',
            '.showoff-side-menu .selectbox__content{background:#242f37;color:var(--lu-ink,#f3f6f5);box-shadow:-.65em 0 1.7em rgba(0,0,0,.32),inset 1px 0 rgba(222,239,243,.14)}',
            '.showoff-side-menu .selectbox-item{border-radius:.5em}.showoff-side-menu .selectbox-item.focus{background:var(--lu-surface,#354349);color:var(--lu-ink,#f3f6f5);outline:.15em solid var(--lu-focus,#a9ef72);outline-offset:-.15em}',
            '@supports(backdrop-filter:blur(16px)){body:not(.lumen-ui) .showoff-side-menu .selectbox__content{background:rgba(33,44,52,.85);backdrop-filter:blur(16px) saturate(115%)}}',
            '@media(max-width:600px){.showoff-thumb{width:4.8em;height:2.7em;margin-right:.55em}}'
        ].join('\n');
        $('<style id="showoff-list-style"></style>').text(css).appendTo(document.head);
    }

    function tvStyles() {
        if (document.getElementById('showoff-tv-style')) return;
        var css = [
            '.showoff-tv-screen{--so-ink:var(--lu-ink,#f3f6f5);--so-muted:var(--lu-muted,#becacb);--so-rail:var(--lu-rail,#222b32);--so-panel:var(--lu-panel,#2b363d);--so-surface:var(--lu-surface,#354349);--so-focus:var(--lu-focus,#a9ef72);--so-onfocus:var(--lu-onfocus,#11220c);--so-edge:rgba(222,239,243,.14);color:var(--so-ink)}',
            '.showoff-tv-head,.showoff-tv-body{padding:0 1.65em}',
            '.showoff-tv-head{padding-bottom:.7em}.showoff-tv-heading,.showoff-tv-tools{display:flex;align-items:center;flex-wrap:wrap}',
            '.showoff-tv-heading{margin:.25em 0 .62em;justify-content:space-between;gap:.35em 1em}.showoff-tv-heading h2{font-size:1.67em;font-weight:690;letter-spacing:-.02em;margin:0}',
            '.showoff-tv-hint,.showoff-tv-count{color:var(--so-muted)}.showoff-tv-count{margin-left:auto;font-variant-numeric:tabular-nums}',
            '.showoff-tv-tools{gap:.42em;padding:.48em .55em;border-radius:.65em;background:linear-gradient(133deg,#283645,#26363a 55%,#192523);box-shadow:inset 0 0 0 1px var(--so-edge)}',
            'body.lumen-mica .showoff-tv-tools{background:var(--lu-mica)}',
            '.showoff-tv-tool{display:inline-flex;align-items:center;border-radius:.52em;padding:.53em .75em;background:var(--so-panel);color:var(--so-ink);max-width:100%;font-weight:620;box-shadow:inset 0 0 0 1px var(--so-edge)}',
            '.showoff-tv-tool span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:18em}.showoff-tv-tool svg,.showoff-tv-star svg{width:1em;height:1em;flex:none;margin-right:.42em}',
            '.showoff-tv-tool.active{background:var(--so-surface);color:var(--so-focus)}.showoff-tv-tool.focus,.showoff-tv-tool:focus-visible{background:var(--so-focus);color:var(--so-onfocus);outline:.13em solid var(--so-focus);outline-offset:.13em}',
            '.showoff-tv-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:.8em .75em;padding:.3em .16em 1.75em}',
            '.showoff-tv-card{min-width:0;border-radius:.67em;position:relative;background:var(--so-panel);color:var(--so-ink);box-shadow:inset 0 0 0 1px var(--so-edge);cursor:pointer}',
            '.showoff-tv-card.focus,.showoff-tv-card:focus-visible{outline:.16em solid var(--so-focus);outline-offset:.05em;background:var(--so-surface);color:var(--so-ink)}',
            '.showoff-tv-art{position:relative;overflow:hidden;border-radius:.67em .67em 0 0;background:linear-gradient(145deg,var(--so-surface),var(--so-rail));color:var(--so-muted);text-align:center}',
            '.showoff-tv-art:before{content:"";display:block;padding-top:51%}.showoff-tv-art img,.showoff-tv-initials{position:absolute;top:0;left:0;width:100%;height:100%}',
            '.showoff-tv-art img{object-fit:contain;background:#151b20;opacity:0}.showoff-tv-art img.loaded{opacity:1}.showoff-tv-initials{display:flex;align-items:center;justify-content:center;font-size:2.25em;font-weight:680;letter-spacing:.02em}',
            '.showoff-tv-star{position:absolute;right:.4em;top:.4em;display:flex;padding:.35em;background:var(--so-rail);color:var(--so-focus);border-radius:50%}.showoff-tv-star svg{margin:0}',
            '.showoff-tv-copy{padding:.52em .65em .6em}.showoff-tv-name,.showoff-tv-group{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
            '.showoff-tv-name{font-size:1.08em;font-weight:660}.showoff-tv-group{font-size:.85em;color:var(--so-muted);margin-top:.18em}.showoff-tv-empty{padding:.9em .2em;color:var(--so-muted)}',
            '@media(min-width:1450px){.showoff-tv-grid{grid-template-columns:repeat(5,minmax(0,1fr))}}',
            '@media(max-width:850px){.showoff-tv-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}',
            '@media(max-width:560px){.showoff-tv-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:.65em .55em}.showoff-tv-head,.showoff-tv-body{padding-left:.95em;padding-right:.95em}.showoff-tv-heading{display:block}.showoff-tv-hint{margin-top:.28em;font-size:.84em}.showoff-tv-count{margin-left:0}}'
        ].join('\n');
        $('<style id="showoff-tv-style"></style>').text(css).appendTo(document.head);
    }

    function channelName(title) {
        var name = title.replace(/^прямой эфир\s+(?:телеканала?\s+)?/i, '').replace(/^«(.+)»$/, '$1');
        return name || title;
    }

    function rutubeMediaUrl(url) {
        return typeof url === 'string' && /^https:\/\/(?:[a-z0-9-]+\.)*(?:rutube\.ru|rtbcdn\.ru)(?::443)?\/\S*$/i.test(url);
    }

    var androidTvBinaryUnavailable = false;
    var oversizedTvChannels = Object.create(null);

    function offerSystemTvRetry() {
        if (window.AndroidJS && typeof window.AndroidJS.openPlayer === 'function' && Lampa.Noty)
            Lampa.Noty.show('Встроенный плеер не получил сегмент. Нажмите «Назад» и откройте канал снова в системном плеере.');
    }

    function rememberOversizedTvChannel(id) {
        if (!id || oversizedTvChannels[id] || !window.AndroidJS ||
                typeof window.AndroidJS.openPlayer !== 'function') return;
        oversizedTvChannels[id] = true;
        offerSystemTvRetry();
    }

    function supportsAndroidTvBinary() {
        if (androidTvBinaryUnavailable || !window.AndroidJS || typeof window.AndroidJS.appVersion !== 'function') return false;
        try {
            // The official Android bridge added binary HTTP responses in v1.12.5.
            var version = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+.]|$)/i.exec(window.AndroidJS.appVersion());
            if (!version) return false;
            var major = Number(version[1]), minor = Number(version[2]), patch = Number(version[3]);
            return major > 1 || major === 1 && (minor > 12 || minor === 12 && patch >= 5);
        } catch (_) {
            return false;
        }
    }

    function androidTvHls(url) {
        return rutubeMediaUrl(url) && Lampa.Platform.is('android') &&
            Lampa.Storage.get('showoff_tv_inner_android', false) === true && supportsAndroidTvBinary() &&
            typeof window.AndroidJS.httpReq === 'function' && Lampa.Android && Lampa.Android.httpReq &&
            window.Hls && Hls.DefaultConfig && typeof Hls.DefaultConfig.loader === 'function' && Hls.isSupported();
    }

    function notifyTvFallback() {
        if (Lampa.Noty) Lampa.Noty.show('Для переключения каналов стрелками обновите Lampa для Android или подключите сервер Showoff.');
    }

    function withAndroidTvHls(url, change, onOversize) {
        if (!androidTvHls(url)) return change();
        var defaults = Hls.DefaultConfig;
        var StandardLoader = defaults.loader;
        defaults.loader = function (config) {
            var fallback = new StandardLoader(config);
            var pending;
            var fallbackActive;
            var loader = this;
            var stats = loader.stats = fallback.stats;

            loader.load = function (context, options, callbacks) {
                loader.context = context;
                if (!rutubeMediaUrl(context.url)) {
                    fallbackActive = true;
                    return fallback.load(context, options, callbacks);
                }
                fallbackActive = false;

                var binary = context.responseType === 'arraybuffer';
                var timeout = Number(options.timeout) || 15000;
                var headers = {};
                if (context.rangeEnd > context.rangeStart) {
                    headers.Range = 'bytes=' + context.rangeStart + '-' + (context.rangeEnd - 1);
                }
                stats.aborted = false;
                stats.loading.start = performance.now();
                stats.loading.first = stats.loading.end = 0;
                var request = pending = {callbacks: callbacks, context: context};
                function finish() {
                    if (pending !== request) return false;
                    pending = null;
                    clearTimeout(request.timer);
                    return true;
                }
                request.timer = setTimeout(function () {
                    if (finish()) callbacks.onTimeout(stats, context, null);
                }, timeout);
                Lampa.Android.httpReq({url: context.url, method: 'GET', headers: headers, timeout: timeout,
                    returnHeaders: true, dataType: binary ? 'base64' : 'json'}, {
                    complite: function (response) {
                        if (!finish()) return;
                        var data;
                        try {
                            if (typeof response === 'string') response = JSON.parse(response);
                            data = response.body;
                            if (typeof data !== 'string') throw new Error('Empty HLS response');
                            if (binary && response.encoding === 'base64') {
                                var bytes = atob(data);
                                var buffer = new Uint8Array(bytes.length);
                                for (var i = 0; i < bytes.length; i++) buffer[i] = bytes.charCodeAt(i);
                                data = buffer.buffer;
                            }
                        } catch (_) {
                            return callbacks.onError({code: 502, text: 'Неверный ответ Android HTTP'}, context, null, stats);
                        }
                        if (binary && response.encoding !== 'base64') {
                            if (data === '[Response too large, skipped]') {
                                if (onOversize) onOversize();
                                return callbacks.onError({code: 413, text: 'Слишком большой сегмент HLS'}, context, null, stats);
                            }
                            if (!androidTvBinaryUnavailable) offerSystemTvRetry();
                            androidTvBinaryUnavailable = true;
                            return callbacks.onError({code: 415, text: 'Android не поддерживает бинарную загрузку HLS'}, context, null, stats);
                        }
                        stats.loaded = stats.total = binary ? data.byteLength : data.length;
                        stats.loading.first = stats.loading.end = performance.now();
                        stats.bwEstimate = stats.loaded * 8000 / Math.max(1, stats.loading.end - stats.loading.start);
                        callbacks.onSuccess({url: response.currentUrl || context.url, data: data, code: 200}, stats, context, null);
                    },
                    error: function (response) {
                        if (finish()) callbacks.onError({code: Number(response && response.status) || 0, text: 'Android HTTP'}, context, null, stats);
                    }
                });
            };

            loader.abort = function () {
                if (fallbackActive) return fallback.abort();
                if (!pending) return;
                var request = pending;
                pending = null;
                clearTimeout(request.timer);
                stats.aborted = true;
                if (request.callbacks.onAbort) request.callbacks.onAbort(stats, request.context, null);
            };
            loader.destroy = function () {
                if (pending) clearTimeout(pending.timer);
                pending = null;
                fallback.destroy();
            };
        };
        try { return change(); }
        finally { defaults.loader = StandardLoader; }
    }

    function launchTvPlayer(options, channelId, onOversize) {
        var player = Lampa.Player;
        var retrySystem = oversizedTvChannels[channelId] || androidTvBinaryUnavailable;
        var useNativeHttp = !oversizedTvChannels[channelId] && androidTvHls(options.url);
        var external = !useNativeHttp && rutubeMediaUrl(options.url) && Lampa.Platform.is('android') && window.AndroidJS &&
            typeof window.AndroidJS.openPlayer === 'function';
        var mode = external ? 'android' : 'inner';
        options.launch_player = mode;
        if (useNativeHttp) options.hls_type = 'hlsjs';
        if (external && !retrySystem && Lampa.Storage.get('showoff_tv_inner_android', false) === true) notifyTvFallback();
        if (player.runas) player.runas(mode);
        try {
            if (!useNativeHttp) return player.iptv(options);
            return withAndroidTvHls(options.url, function () { return player.iptv(options); }, onOversize || function () {
                rememberOversizedTvChannel(channelId);
            });
        } finally {
            if (player.runas) player.runas('');
        }
    }

    function startTvSession(channels, position, first, onTune) {
        var tv = Lampa.PlayerIPTV;
        var request, pending = -1, revision = 0, candidate, listening = false, disposed = false;

        function item(index, data) {
            var channel = channels[index];
            // Lampa inserts this name into its IPTV panel template.
            return {position: index, name: String(channel.title).replace(/</g, '＜'), group: channel.stream ? 'IPTV' : 'RUTUBE',
                logo: channel.thumbnail, url: data.url, hls_type: data.hls_type};
        }

        var playing = item(position, first);
        var options = {title: playing.name, url: playing.url, hls_type: first.hls_type, position: position,
            total: channels.length, onGetChannel: select, onPlay: tuned,
            onGetProgram: function (channel, pos, container) { container.text('Телепрограмма недоступна'); }};

        function cancel() {
            revision++;
            pending = -1;
            if (request) request.abort();
            request = null;
            candidate = null;
        }

        // PlayerIPTV needs a playable channel synchronously, including while a new URL is loading.
        function select(index) {
            if (index === playing.position || disposed) {
                cancel();
                return playing;
            }
            if (candidate && candidate.position === index) return candidate;
            if (channels[index] && channels[index].stream) {
                cancel();
                candidate = item(index, {url: channels[index].stream});
                return candidate;
            }
            if (index !== pending && channels[index]) {
                cancel();
                pending = index;
                var version = revision;
                request = providerRequest('/play', {source: 'rutube', id: channels[index].id, live: 1}, function (data) {
                    if (disposed || version !== revision || tv.playning() !== options) return;
                    request = null;
                    candidate = item(index, data);
                    withAndroidTvHls(data.url, function () {
                        tv.redrawChannel();
                        tv.play();
                    }, function () {
                        if (!disposed && tv.playning() === options &&
                                (playing.position === index || candidate && candidate.position === index))
                            rememberOversizedTvChannel(channels[index].id);
                    });
                }, function (message) {
                    if (disposed || version !== revision || tv.playning() !== options) return;
                    request = null;
                    Lampa.Noty.show(channels[index].title.replace(/</g, '＜') + ' · ' + message);
                });
            }
            return playing;
        }

        function tuned(channel) {
            playing = channel;
            options.title = channel.name;
            options.url = channel.url;
            options.position = channel.position;
            onTune(channels[channel.position]);
            if (!listening) {
                listening = true;
                Lampa.Keypad.listener.follow('keydown', arrow);
                Lampa.Player.listener.follow('destroy', dispose);
            }
            candidate = null;
            pending = -1;
        }

        function arrow(event) {
            if (!event.enabled || tv.playning() !== options || !event.event ||
                    ['player', 'player_tv', 'player-loading'].indexOf(Lampa.Controller.enabled().name) < 0) return;
            var up = event.code === 38 || event.code === 29460;
            if (!up && event.code !== 40 && event.code !== 29461) return;
            event.event.preventDefault();
            if (up) tv.prevChannel();
            else tv.nextChannel();
            if (candidate && channels[candidate.position].stream) tv.play();
        }

        function dispose() {
            disposed = true;
            cancel();
            Lampa.Keypad.listener.remove('keydown', arrow);
            Lampa.Player.listener.remove('destroy', dispose);
        }
        launchTvPlayer(options, channels[position].id, function () {
            if (!disposed && playing.position === position) rememberOversizedTvChannel(channels[position].id);
        });
        return dispose;
    }

    function TvChannels(object) {
        var screen = this;
        var publicTv = Boolean(object && object.showoffPublicTv);
        var scroll = new Lampa.Scroll({over: true, nopadding: true});
        var root = $('<div class="showoff-tv-screen"></div>');
        var head = $('<div class="showoff-tv-head"></div>').appendTo(root);
        var catalog, stream, channels, last, stopTv, filter = '', group = '', favoritesOnly = false, closed = false;
        var favorites = Lampa.Storage.get('showoff_tv_favorites', []) || [];
        if (!Array.isArray(favorites)) favorites = [];

        function active() {
            var activity = Lampa.Activity.active();
            return !closed && activity && activity.activity === screen.activity;
        }

        function focus() {
            Lampa.Controller.collectionSet(root);
            Lampa.Controller.collectionFocus(last, root);
        }

        function bind(button, enter, inGrid) {
            return button.on('hover:enter', enter).on('hover:focus', function () {
                last = this;
                if (inGrid) scroll.update(button, true);
            });
        }

        function icon(name) {
            return '<svg aria-hidden="true"><use xlink:href="#sprite-' + name + '"></use></svg>';
        }

        function tool(tools, title, symbol, enter, enabled) {
            var button = $('<div class="showoff-tv-tool selector" role="button"></div>').append(icon(symbol));
            $('<span></span>').text(title).appendTo(button);
            return bind(button.toggleClass('active', !!enabled), enter).appendTo(tools);
        }

        function cancelStream() {
            if (stream) stream.abort();
            stream = null;
        }

        function play(channel) {
            cancelStream();
            if (channel.stream) return openResolved({url: channel.stream});
            screen.activity.loader(true);
            stream = providerRequest('/play', {source: 'rutube', id: channel.id, live: 1}, openResolved, function (message) {
                screen.activity.loader(false);
                if (active()) Lampa.Noty.show(message);
            });
            function openResolved(data) {
                screen.activity.loader(false);
                if (!active()) return;
                if (stopTv) stopTv();
                stopTv = startTvSession(channels, channels.indexOf(channel), data, function (tuned) {
                    var card = root.find('.showoff-tv-card').filter(function () {
                        return this.getAttribute('data-tv-id') === tuned.id;
                    })[0];
                    if (card) last = card;
                });
            }
        }

        function channelCard(channel) {
            var name = channelName(channel.title);
            var card = $('<div class="showoff-tv-card selector" role="button"></div>').attr({
                'data-tv-id': channel.id, 'aria-label': name, title: name
            });
            var art = $('<div class="showoff-tv-art" aria-hidden="true"></div>').appendTo(card);
            var initials = name.split(/\s+/).slice(0, 2).map(function (word) { return word.charAt(0); }).join('');
            $('<div class="showoff-tv-initials"></div>').text(initials.toUpperCase()).appendTo(art);
            if (httpsThumbnail(channel.thumbnail)) {
                $(document.createElement('img')).attr({alt: '', loading: 'lazy', decoding: 'async'})
                    .one('load', function () { $(this).addClass('loaded'); })
                    .one('error', function () { $(this).remove(); }).attr('src', channel.thumbnail).appendTo(art);
            }
            function markFavorite(added) {
                art.find('.showoff-tv-star').remove();
                if (added) $('<div class="showoff-tv-star"></div>').append(icon('star')).appendTo(art);
            }
            markFavorite(favorites.indexOf(channel.id) >= 0);
            var copy = $('<div class="showoff-tv-copy"></div>').appendTo(card);
            $('<div class="showoff-tv-name"></div>').text(name).appendTo(copy);
            if (channel.groups && channel.groups.length) $('<div class="showoff-tv-group"></div>').text(channel.groups.join(' · ')).appendTo(copy);
            bind(card, function () { play(channel); }, true).on('hover:long', function () {
                var index = favorites.indexOf(channel.id);
                if (index < 0) favorites.push(channel.id);
                else favorites.splice(index, 1);
                Lampa.Storage.set('showoff_tv_favorites', favorites);
                if (favoritesOnly) draw();
                else markFavorite(index < 0);
            });
            return card;
        }

        function draw(preferred) {
            var previousId = last && $(last).attr('data-tv-id');
            scroll.clear();
            head.empty();
            last = null;
            var heading = $('<div class="showoff-tv-heading"><h2></h2></div>').appendTo(head);
            heading.find('h2').text(publicTv ? publicTvTitle : 'Телеканалы');
            $('<div class="showoff-tv-hint"></div>').text(favoritesOnly ?
                'Удерживайте OK, чтобы убрать канал из избранного' : 'Удерживайте OK, чтобы добавить канал в избранное').appendTo(heading);
            var tools = $('<div class="showoff-tv-tools"></div>').appendTo(head);
            if (!publicTv) tool(tools, 'Открытые эфиры IPTV', 'tv', openPublicTv);
            var search = tool(tools, filter || 'Найти канал', 'search', function () {
                Lampa.Input.edit({title: 'Найти канал', value: filter, free: true, nosave: true}, function (value) {
                    if (!active()) return;
                    filter = $.trim(value || '');
                    draw('result');
                    Lampa.Controller.toggle('content');
                });
            }, filter);
            var categories = [];
            channels.forEach(function (channel) {
                (channel.groups || []).forEach(function (name) {
                    if (categories.indexOf(name) < 0) categories.push(name);
                });
            });
            var category = categories.length && tool(tools, group || 'Все категории', 'filter', function () {
                Lampa.Select.show({title: 'Категория каналов', items: [''].concat(categories.sort()).map(function (name) {
                    return {title: name || 'Все категории', value: name, selected: group === name};
                }), onSelect: function (choice) {
                    group = choice.value;
                    draw('result');
                    Lampa.Controller.toggle('content');
                }, onBack: function () { Lampa.Controller.toggle('content'); }});
            }, group);
            var fav = tool(tools, 'Избранное', 'star', function () {
                favoritesOnly = !favoritesOnly;
                draw('favorites');
            }, favoritesOnly).attr('aria-pressed', String(favoritesOnly));
            var query = filter.toLowerCase().replace(/ё/g, 'е');
            var shown = channels.filter(function (channel) {
                return (!favoritesOnly || favorites.indexOf(channel.id) >= 0) &&
                    (!group || (channel.groups || []).indexOf(group) >= 0) &&
                    channel.title.toLowerCase().replace(/ё/g, 'е').indexOf(query) !== -1;
            });
            var n = shown.length, lastDigit = n % 10, teens = n % 100 >= 11 && n % 100 <= 14;
            var noun = !teens && lastDigit === 1 ? 'канал' : !teens && lastDigit >= 2 && lastDigit <= 4 ? 'канала' : 'каналов';
            $('<div class="showoff-tv-count"></div>').text(n + ' ' + noun).appendTo(tools);
            var grid = $('<div class="showoff-tv-grid"></div>');
            shown.forEach(function (channel) {
                var card = channelCard(channel).appendTo(grid);
                if (channel.id === previousId) last = card[0];
            });
            scroll.append(grid);
            if (!shown.length) {
                scroll.append($('<div class="showoff-tv-empty"></div>').text(
                    favoritesOnly && !favorites.length ? 'Пока нет избранных каналов.' : 'Каналы не найдены.'));
                if (filter || group || favoritesOnly) {
                    tool(grid, 'Показать все каналы', 'tv', function () {
                        filter = group = '';
                        favoritesOnly = false;
                        draw('result');
                    });
                }
            }
            if (preferred === 'favorites') last = fav[0];
            else if (!last || preferred === 'result') last = grid.find('.showoff-tv-card')[0] || (group && category ? category[0] : search[0]);
            Lampa.Layer.update(root);
            if (active() && Lampa.Controller.enabled().name === 'content') focus();
        }

        function load() {
            screen.activity.loader(true);
            catalog = providerRequest('/channels', {source: 'rutube'}, function (data) {
                if (closed) return;
                screen.activity.loader(false);
                channels = data.items || [];
                draw();
            }, function (message) {
                if (closed) return;
                screen.activity.loader(false);
                scroll.clear();
                scroll.append($('<div class="settings-param-title"></div>').text(message));
                head.empty();
                last = tool(head, 'Повторить загрузку каналов', 'tv', load)[0];
                tool(head, 'Открытые эфиры IPTV', 'tv', openPublicTv);
                if (active() && Lampa.Controller.enabled().name === 'content') focus();
            });
        }

        this.create = function () {
            tvStyles();
            scroll.minus(head);
            scroll.body().addClass('showoff-tv-body');
            root.append(scroll.render());
            if (publicTv) {
                channels = publicTvChannels.slice();
                draw();
            } else {
                tool(head, 'Открытые эфиры IPTV', 'tv', openPublicTv);
                load();
            }
        };
        this.render = function (js) { return js ? root[0] : root; };
        this.start = function () {
            Lampa.Controller.add('content', {
                toggle: focus,
                up: function () {
                    if (Navigator.canmove('up')) Navigator.move('up');
                    else Lampa.Controller.toggle('head');
                },
                down: function () { Navigator.move('down'); },
                right: function () { Navigator.move('right'); },
                left: function () {
                    if (Navigator.canmove('left')) Navigator.move('left');
                    else Lampa.Controller.toggle('menu');
                },
                back: function () { Lampa.Activity.backward(); }
            });
            Lampa.Controller.toggle('content');
        };
        this.pause = this.stop = function () {
            cancelStream();
            if (channels) screen.activity.loader(false);
        };
        this.destroy = function () {
            closed = true;
            if (stopTv) stopTv();
            if (catalog) catalog.abort();
            cancelStream();
            scroll.destroy();
        };
    }

    function installTv() {
        Lampa.Component.add('showoff_tv', TvChannels);
        function open() {
            Lampa.Activity.push({component: 'showoff_tv', title: tvTitle, url: ''});
        }
        var icon = '<svg><use xlink:href="#sprite-tv"></use></svg>';
        if (Lampa.Menu && Lampa.Menu.addButton) Lampa.Menu.addButton(icon, tvTitle, open);
        else if (typeof document !== 'undefined') {
            $('<li class="menu__item selector"><div class="menu__ico">' + icon +
                '</div><div class="menu__text">' + tvTitle + '</div></li>')
                .on('hover:enter', open).appendTo($('.menu .menu__list').first());
        }
        // The CUB IPTV component builds its playlist picker and group menu asynchronously.
        function bindIptv(event) {
            if (event.component !== 'iptv' || !window.MutationObserver) return;
            var activity = event.object.activity;
            if (event.type === 'destroy' && activity.showoffTvObserver) activity.showoffTvObserver.disconnect();
            if (event.type !== 'create' || activity.showoffTvObserver) return;
            var root = activity.render();
            function addEntry() {
                root.find('.iptv-list__items .scroll__body, .iptv-menu__list').each(function () {
                    var list = $(this);
                    if (list.children('.showoff-tv-entry').length) return;
                    var button = $('<div class="selector showoff-tv-entry"></div>').text(tvTitle)
                        .addClass(list.hasClass('iptv-menu__list') ? 'iptv-menu__list-item' : 'iptv-playlist-item')
                        .on('hover:enter', open).prependTo(list);
                    var current = Lampa.Activity.active();
                    if (current && current.activity === activity && Lampa.Controller.enabled().name === 'content' &&
                            (!root.find('.focus').length || list.closest('.iptv-menu, .iptv-list').find('.focus').length)) {
                        Lampa.Controller.collectionAppend(button);
                    }
                });
            }
            activity.showoffTvObserver = new window.MutationObserver(addEntry);
            activity.showoffTvObserver.observe(root[0], {childList: true, subtree: true});
            addEntry();
        }
        Lampa.Listener.follow('activity', bindIptv);
        var current = Lampa.Activity && Lampa.Activity.active && Lampa.Activity.active();
        if (current && current.component === 'iptv') bindIptv({type: 'create', component: 'iptv', object: current});
    }

    function showoffCard(movie, source, context) {
        var season = positiveInt(context && context.season);
        var episode = positiveInt(context && context.episode);
        var isSeries = season > 0 || movie.media_type === 'tv' || (movie.media_type !== 'movie' &&
            !!(movie.first_air_date || movie.number_of_seasons || (movie.seasons && movie.seasons.length) ||
            (!movie.release_date && (movie.name || movie.original_name))));
        var title = $.trim(isSeries ? movie.name || movie.original_name || movie.title || movie.original_title || '' :
            movie.title || movie.original_title || movie.name || movie.original_name || '');
        if (!title) return false;
        var seriesTitle = title;
        if (season) title += ' ' + season + ' сезон';
        if (episode) title += ' ' + episode + ' серия';
        Lampa.Activity.push({component: 'showoff', url: '', movie: movie, search: title, title: title,
            source: movie.source || source || 'tmdb',
            series: isSeries, seriesTitle: seriesTitle, season: season, episode: episode,
            showoffNativeEpisode: Boolean(season && episode && context && context.nativeEpisode)});
        return true;
    }

    function bindNativeEpisode(item, movie, activity) {
        var data = item && item.data;
        var params = data && data.params;
        if (!movie || movie.adult || !activity || !params || typeof params.onEnter !== 'function' ||
            item.showoffNativeEpisode || typeof item.render !== 'function') return;
        var season = positiveInt(data.season_number);
        var episode = positiveInt(data.episode_number);
        // Keep specials without an exact positive season, upcoming items and announcement tiles native.
        var now = new Date();
        var today = [now.getFullYear(), ('0' + (now.getMonth() + 1)).slice(-2), ('0' + now.getDate()).slice(-2)].join('-');
        var air = typeof data.air_date === 'string' && data.air_date.slice(0, 10);
        if (!season || !episode || data.comeing || data.upcoming ||
            (air && (data.left_days > 0 || /^\d{4}-\d{2}-\d{2}$/.test(air) && air > today))) return;
        var node = item.render(true);
        if (!node || typeof node.addEventListener !== 'function') return;
        var nativeEnter = params.onEnter;
        function canOpen() {
            return Lampa.Activity.active() === activity && !(window.lampa_settings && window.lampa_settings.read_only) &&
                (!Lampa.Component.get || Lampa.Component.get('showoff'));
        }

        // Lampa's own 'Mark' module reads this per-item callback on ordinary OK.
        params.onEnter = function (selected) {
            if (canOpen() && showoffCard(movie, activity.source, {season: season, episode: episode, nativeEpisode: true})) return;
            return nativeEnter.apply(this, arguments);
        };
        node.addEventListener('hover:long', function () {
            if (canOpen()) nativeEnter.call(params, item);
        });
        item.showoffNativeEpisode = true;
    }

    function bindNativeSeasonList(event) {
        var activity = event.object;
        var component = activity && activity.activity && activity.activity.component;
        if (event.type !== 'init' || event.component !== 'episodes' || !activity || !activity.card ||
            !component || typeof component.use !== 'function') return;
        component.use({
            onAppend: function (item) { bindNativeEpisode(item, activity.card, activity); }
        });
    }

    function bindNativeEpisodeRow(event) {
        var line = event.item;
        var movie = event.data && event.data.movie;
        var activity = event.link && event.link.object;
        if (!line || !activity || !movie) return;
        (line.items || []).forEach(function (item) { bindNativeEpisode(item, movie, activity); });
        if (typeof line.use === 'function') line.use({
            onAppend: function (item) { bindNativeEpisode(item, movie, activity); }
        });
    }

    function install() {
        if (window.showoffInstalled) return;
        window.showoffInstalled = true;
        if (direct) settings();
        installTv();
        Lampa.Component.add('showoff', ResultList);
        Lampa.Listener.follow('activity', bindNativeSeasonList);
        Lampa.Listener.follow('activity', function (event) {
            var activity = event.object && event.object.activity;
            if (event.type !== 'start' || event.component !== 'full' || !activity) return;
            activity.render().find('.showoff--main').each(function () {
                var refresh = $(this).data('showoff-card-resume');
                if (refresh) refresh();
            });
        });
        Lampa.Listener.follow('full', function (event) {
            if (event.type === 'build' && event.name === 'episodes') bindNativeEpisodeRow(event);
            if (event.type !== 'complite' || !event.data || !event.data.movie) return;
            var movie = event.data.movie;
            var root = event.object.activity.render();
            if (root.find('.view--showoff, .showoff--main').length) return;
            var button = $('<div class="full-start__button selector view--showoff">' +
                '<svg><use xlink:href="#sprite-play"></use></svg><span>RUTUBE / VK Видео</span></div>');
            button.on('hover:enter', function (_, context) {
                if (!showoffCard(movie, event.object.source, context))
                    Lampa.Noty.show('У карточки нет названия для поиска.');
            });
            var sourcesPanel = root.find('.buttons--container').first();
            var mainPanel = root.find('.full-start-new__buttons, .full-start__buttons').first();
            if (sourcesPanel.length) {
                var torrent = sourcesPanel.find('.view--torrent').first();
                if (torrent.length) torrent.after(button);
                else sourcesPanel.append(button);
            }
            if (mainPanel.length) {
                var mainButton = $('<div class="full-start__button selector showoff--main">' +
                    '<svg><use xlink:href="#sprite-play"></use></svg><span>RUTUBE / VK Видео</span></div>');
                function refreshCardResume() {
                    var point = cardResumePoint(movie, event.object.source);
                    mainButton.toggleClass('showoff--resume-card', !!point).find('span')
                        .text(point ? 'Продолжить · ' + point.season + '×' + point.episode : 'RUTUBE / VK Видео');
                    mainButton.attr('aria-label', point ? 'Продолжить в Showoff: сезон ' + point.season + ', серия ' + point.episode : 'RUTUBE / VK Видео');
                }
                mainButton.data('showoff-card-resume', refreshCardResume);
                mainButton.on('hover:enter', function () { button.trigger('hover:enter'); });
                refreshCardResume();
                var play = mainPanel.find('.button--play').first();
                if (play.length) play.after(mainButton);
                else mainPanel.prepend(mainButton);
            } else if (!sourcesPanel.length) {
                root.append(button);
            }
        });
        if (typeof Lampa.Listener.send === 'function') Lampa.Listener.send('showoff', {type: 'ready'});
    }

    if (window.appready) install();
    else Lampa.Listener.follow('app', function (event) {
        if (event.type === 'ready') install();
    });
})();
