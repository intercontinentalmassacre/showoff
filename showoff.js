/* Showoff — источник RUTUBE и VK Видео для Lampa */
(function () {
    'use strict';

    var base = "__SHOWOFF_BASE_URL__";
    var direct = base.indexOf("__SHOWOFF_") === 0;
    var sources = [{id: 'rutube', name: 'RUTUBE'}, {id: 'vk', name: 'VK Видео'}];

    var tokenKey = 'showoff_device_vk_token';
    var guestSession;
    var guestClient = '52461373';
    var guestVersion = '?v=5.282&client_id=' + guestClient;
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

    function ResultList(object) {
        var screen = this;
        var explorer = new Lampa.Explorer(object);
        var scroll = new Lampa.Scroll({mask: true, over: true});
        var pending = [];
        var lastFocus;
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
        var viewProfile;

        function seriesKey() {
            var card = object.movie || {};
            var catalog = card.source || object.source || 'tmdb';
            if (card.id) return JSON.stringify([catalog, String(card.id)]);
            var title = $.trim(String(card.original_name || object.seriesTitle || card.name || object.search || '')).toLowerCase();
            return title ? JSON.stringify([catalog, title, String(card.first_air_date || '').slice(0, 4)]) : '';
        }

        function savedResume() {
            return resumeEntries(resumeStorage(watchedProfile()))[seriesKey()];
        }

        function resumePoint(entry, profile) {
            if (!series || !entry || !entry.video || !entry.source || !entry.video.id) return null;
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
            var server = direct ? serverUrl() : base;
            var xhr = direct && !server ? directRequest(path, params) :
                $.ajax({url: server + path, data: params, dataType: 'json', timeout: 30000});
            pending.push(xhr);
            xhr.done(function (data) {
                if (!closed) {
                    if (data.path) data.url = server + data.path;
                    done(data);
                }
            }).fail(function (response, reason) {
                if (!closed && reason !== 'abort') {
                    var detail = response.responseJSON;
                    failed(detail && detail.error || 'Сервер Showoff недоступен. Проверьте подключение.',
                        !detail || detail.retryable !== false, detail && detail.code);
                }
            }).always(function () {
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
            if (filterButton) filterButton.text('Фильтр · ' + sourceName(preferredSource()) + ' · ' + qualityName(preferredQuality()));
        }

        function closeFilterMenu() {
            if (current()) Lampa.Controller.toggle(filterReturn);
        }

        function showFilterChoice(kind) {
            var isSource = kind === 'source';
            var value = isSource ? preferredSource() : preferredQuality();
            var values = isSource ? ['all', 'rutube', 'vk'] : ['auto', '144', '240', '360', '480', '720', '1080', '1440', '2160'];
            if (!isSource && values.indexOf(value) < 0) values.push(value);
            Lampa.Select.show({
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

        function showFilterMenu() {
            var items = [
                {title: 'Источник: ' + sourceName(preferredSource()), value: 'source'},
                {title: 'Качество: ' + qualityName(preferredQuality()), value: 'quality'}
            ];
            var seasons = series ? availableSeasons() : [];
            if (seasons.length) items.unshift({
                title: seriesView === 'season' ? 'Сезон: ' + chooserFocus : 'Сезон', value: 'season'
            });
            Lampa.Select.show({
                title: 'Настройки Showoff',
                items: items,
                onSelect: function (item) {
                    if (item.value === 'season') showSeasonChoice();
                    else showFilterChoice(item.value);
                },
                onBack: closeFilterMenu
            });
        }

        function showSeasonChoice() {
            Lampa.Select.show({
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
            filterButton = $('<div class="simple-button simple-button--filter selector showoff-filter-button"></div>');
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
            var focus = lastFocus && $.contains(list[0], lastFocus) ? lastFocus : false;
            Lampa.Controller.collectionFocus(focus, list);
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

        function watchKey(episode) {
            if (!series || !episode) return;
            if (episode.season && episode.number) {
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

        function refreshResume() {
            var saved = savedResume();
            var season = seriesView === 'season' ? chooserFocus : 0;
            var show = seriesView !== 'seasons' && saved && saved.id && saved.season === season &&
                (!contextEpisode || contextEpisode === saved.episode);
            var source = show && selectedSources().filter(function (s) { return s.id === saved.source; })[0];
            var match = show && seasonGroup && seasonGroup.entries.filter(function (entry) {
                return entry.number === saved.episode && (!source || entry.source.id === source.id && String(entry.video.id) === saved.id);
            })[0];
            if (!source && !match) {
                if (resumeButton) resumeButton.remove();
                resumeButton = resumeEntry = null;
                return;
            }
            if (!resumeButton || !$.contains(scroll.body()[0], resumeButton[0])) {
                resumeButton = row('', '', function () {
                    if (resumeEntry) play(resumeEntry.source, resumeEntry.video, resumeButton, null, resumeEntry);
                }).addClass('showoff-resume');
                scroll.body().prepend(resumeButton);
            }
            resumeEntry = match || {source: source, video: {id: saved.id, title: saved.title}, season: season,
                number: saved.episode, label: saved.title, item: resumeButton, group: seasonGroup};
            var location = [];
            if (season) location.push('сезон ' + season);
            if (saved.episode) location.push('серия ' + saved.episode);
            resumeButton.find('.torrent-item__title').text('Продолжить' + (location.length ? ' · ' + location.join(', ') : ''));
            resumeButton.find('.torrent-item__details').text(resumeEntry.source.name + ' · ' + resumeEntry.video.title);
        }

        function refreshWatched(event) {
            if (event.name === resumeStorage(watchedProfile())) {
                refreshResume();
                return;
            }
            if (event.name === 'account' && viewProfile !== watchedProfile() && current()) openSavedSeries();
            if (event.name !== watchedProfile() && event.name !== 'account') return;
            scroll.body().find('[data-showoff-watch]').each(function () {
                var item = $(this);
                item.data('showoff-watch-update')(watched(item.attr('data-showoff-watch')));
            });
        }

        function episodeChoices(episode) {
            if (!episode || !episode.group || !episode.season || !episode.number) return [];
            var choices = {};
            episode.group.entries.forEach(function (entry) {
                if (entry.season !== episode.season || !entry.number) return;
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
            listSearch(source, object.search, function (error, items) {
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

        function showChoices(title, choices) {
            Lampa.Select.show({
                title: title,
                items: choices,
                onSelect: function (choice) {
                    if (current()) {
                        Lampa.Controller.toggle('content');
                        choice.run();
                    }
                },
                onBack: function () { if (current()) Lampa.Controller.toggle('content'); }
            });
        }

        function chooseQuality(episode, options) {
            cancelQuality();
            var origin = lastFocus;
            options.addClass('showoff-loading').attr('aria-busy', 'true');
            function stillHere() {
                return current() && Lampa.Controller.enabled().name === 'content' && lastFocus === origin &&
                    $.contains(scroll.render()[0], episode.item[0]);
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
                showChoices('Качество видео', [choice(0)].concat(heights.map(choice)));
            }, function (message) { if (stillHere()) Lampa.Noty.show(message); });
            qualityRequest = xhr;
            xhr.always(function () {
                if (qualityRequest === xhr) qualityRequest = null;
                options.removeClass('showoff-loading').removeAttr('aria-busy');
            });
        }

        function videoRow(source, video, group) {
            if (!document.getElementById('showoff-list-style')) {
                $('<style id="showoff-list-style"></style>').text(
                    '.showoff-line{display:flex;align-items:stretch;margin-bottom:.85em}' +
                    '.showoff-line>.showoff-video{display:flex;align-items:center;min-width:0;flex:1;padding:.8em}' +
                    '.showoff-copy{flex:1;min-width:0}.showoff-copy .torrent-item__title{word-break:normal;overflow-wrap:break-word}' +
                    '.showoff-copy .torrent-item__details,.showoff-original{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
                    '.showoff-copy .torrent-item__details,.showoff-original{color:inherit;opacity:.76}' +
                    '.showoff-original{font-size:.92em;margin-top:.25em}.showoff-watched{font-weight:600;margin-top:.25em}' +
                    '.showoff-thumb{width:7.2em;height:4.05em;object-fit:cover;flex:none;border-radius:.2em;margin-right:1em}' +
                    '.showoff-line>.showoff-options{margin:0 0 0 .85em;padding:.6em;display:flex;align-items:center;justify-content:center;min-width:3.3em}' +
                    '.showoff-options svg{width:1.55em;height:1.3em}.showoff-loading svg{display:none}.showoff-loading:before{content:"…"}' +
                    '@media(max-width:600px){.showoff-thumb{width:4.8em;height:2.7em;margin-right:.65em}}'
                ).appendTo(document.head);
            }
            var info = [source.name];
            if (video.author) info.push(video.author);
            if (video.duration > 0) info.push(duration(video.duration));
            var numbers = videoNumbers(video);
            var label = series ? episodeLabel(video, object.seriesTitle, numbers) : video.title;
            var item = row(label, info.join(' · '), function () {
                cancelQuality();
                play(source, video, item, null, episode);
            }).addClass('showoff-video');
            var episode = {source: source, video: video, season: numbers.season, number: numbers.end ? null : numbers.episode,
                group: group || null, item: item, label: label};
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
            var options = $('<div class="torrent-item selector showoff-options" role="button">' +
                '<svg aria-hidden="true"><use xlink:href="#sprite-dots"></use></svg></div>');
            var actionLabel = series ? 'Качество и действия с серией' : 'Выбрать качество';
            options.attr('aria-label', actionLabel).attr('title', actionLabel);
            var line = $('<div class="showoff-line"></div>').append(item, options);
            function actions() {
                cancelQuality();
                var choices = series ? episodeActions(source, video, episode) : [];
                if (!choices.length) return chooseQuality(episode, options);
                showChoices(label, [{title: 'Качество видео', run: function () { chooseQuality(episode, options); }}].concat(choices));
            }
            item.on('hover:long', actions);
            options.on('hover:focus', function () { lastFocus = this; scroll.update(line, true); }).on('hover:enter', actions);
            return line;
        }

        function listSearch(source, query, callback) {
            var generation = listGeneration;
            var xhr = request('/search', {source: source.id, q: query}, function (data) {
                if (generation !== listGeneration) return;
                var items = data.items || [];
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
            else renderSeasons();
        }

        function showInitialView(view) {
            cancelListRequests();
            seriesView = view;
            seasonGroup = null;
            contextEpisode = 0;
            resumeButton = resumeEntry = null;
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
            listSearch(source, object.seriesTitle, function (error, items) {
                initialLoading[source.id] = false;
                if (error) initialErrors[source.id] = error;
                else initialResults[source.id] = items;
                renderInitialView();
            });
        }

        function renderUnknown() {
            scroll.body().empty();
            refreshResume();
            var empty = !resumeEntry;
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

        function openSeason(n, episode) {
            cancelListRequests();
            var group = {season: n, entries: []};
            seasonGroup = group;
            seriesView = 'season';
            chooserFocus = n;
            contextEpisode = episode;
            scroll.body().empty();
            lastFocus = null;
            rememberSeason(n);
            refreshResume();
            selectedSources().forEach(function (source) {
                var section = $('<div></div>');
                scroll.append(section);
                function load() {
                    group.entries = group.entries.filter(function (entry) { return entry.source.id !== source.id; });
                    section.empty().append($('<div class="settings-param-title"></div>').text(source.name + ' · Сезон ' + n + ' · Поиск…'));
                    var query = object.seriesTitle + ' ' + n + ' сезон';
                    if (contextEpisode > 0) query += ' ' + contextEpisode + ' серия';
                    listSearch(source, query, function (error, items) {
                        section.empty().append($('<div class="settings-param-title"></div>').text(source.name + ' · Сезон ' + n));
                        if (error) {
                            var retry = row(source.name, error.message + (error.retryable ? ' Нажмите, чтобы повторить.' : ''), load);
                            if (!error.retryable) retry.removeClass('selector');
                            section.append(retry);
                        }
                        var previouslyFound = (initialResults[source.id] || []).filter(function (video) {
                            return videoNumbers(video).season === n;
                        });
                        var merged = previouslyFound.concat(items || []);
                        var seen = {};
                        merged = merged.filter(function (video) {
                            var numbers = videoNumbers(video);
                            if (numbers.season && numbers.season !== n || seen[video.id]) return false;
                            seen[video.id] = true;
                            return true;
                        });
                        merged.sort(function (a, b) {
                            var x = videoNumbers(a), y = videoNumbers(b);
                            var ax = x.season === n ? 0 : 1, by = y.season === n ? 0 : 1;
                            return ax - by || (x.episode || Infinity) - (y.episode || Infinity);
                        });
                        var unknownHead = false;
                        merged.forEach(function (video) {
                            if (!videoNumbers(video).season && !unknownHead) {
                                unknownHead = true;
                                section.append($('<div class="settings-param-title"></div>').text('Без указанного сезона'));
                            }
                            section.append(videoRow(source, video, group));
                        });
                        if (!merged.length && !error) section.append(row('Ничего не найдено', 'Повторить поиск', load));
                        refreshResume();
                        refreshFocus();
                    });
                }
                load();
                // Some cards contain only the episode that opened Showoff.
                var movie = object.movie || {};
                if (!movie.number_of_seasons && !(movie.seasons && movie.seasons.length) &&
                        !initialResults[source.id] && !initialErrors[source.id]) loadInitial(source);
            });
            refreshFocus();
        }

        this.create = function () {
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
                left: openFilterMenu,
                back: function () { Lampa.Controller.toggle('content'); }
            });
            Lampa.Controller.add('content', {
                toggle: focusList,
                up: function () {
                    if (Navigator.canmove('up')) Navigator.move('up');
                    else Lampa.Controller.toggle('showoff-filter-head');
                },
                down: function () { Navigator.move('down'); },
                right: function () {
                    if ($(lastFocus).hasClass('showoff-video')) Navigator.move('right');
                },
                left: function () {
                    if ($(lastFocus).hasClass('showoff-options')) Navigator.move('left');
                    else openFilterMenu();
                },
                back: function () {
                    if (series && seriesView !== 'seasons') {
                        showInitialView('seasons');
                    } else Lampa.Activity.backward();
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

    function install() {
        if (window.showoffInstalled) return;
        window.showoffInstalled = true;
        if (direct) settings();
        Lampa.Component.add('showoff', ResultList);
        Lampa.Listener.follow('full', function (event) {
            if (event.type !== 'complite' || !event.data || !event.data.movie) return;
            var movie = event.data.movie;
            var root = event.object.activity.render();
            if (root.find('.view--showoff, .showoff--main').length) return;
            var button = $('<div class="full-start__button selector view--showoff">' +
                '<svg><use xlink:href="#sprite-play"></use></svg><span>RUTUBE / VK Видео</span></div>');
            button.on('hover:enter', function (_, context) {
                var title = $.trim(movie.title || movie.name || movie.original_title || movie.original_name || '');
                if (!title) return Lampa.Noty.show('У карточки нет названия для поиска.');
                var seriesTitle = title;
                var season = Number(context && context.season) || 0;
                var episode = Number(context && context.episode) || 0;
                var isSeries = season > 0 || movie.media_type === 'tv' || (movie.media_type !== 'movie' &&
                    !!(movie.first_air_date || movie.number_of_seasons || (movie.seasons && movie.seasons.length) ||
                    (!movie.release_date && (movie.name || movie.original_name))));
                if (season > 0) title += ' ' + season + ' сезон';
                if (episode > 0) title += ' ' + episode + ' серия';
                Lampa.Activity.push({component: 'showoff', url: '', movie: movie, search: title, title: title,
                    source: movie.source || event.object.source || 'tmdb',
                    series: isSeries, seriesTitle: seriesTitle, season: season, episode: episode});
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
                mainButton.on('hover:enter', function () { button.trigger('hover:enter'); });
                mainPanel.prepend(mainButton);
            } else if (!sourcesPanel.length) {
                root.append(button);
            }
        });
    }

    if (window.appready) install();
    else Lampa.Listener.follow('app', function (event) {
        if (event.type === 'ready') install();
    });
})();
