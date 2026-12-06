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

        function fail(message, retryable) {
            d.reject({responseJSON: {error: message, retryable: retryable !== false}});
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

        function openRutube(options) {
            var fallback = options['default'];
            var hls = [options.m3u8, options.hls];
            if (/\.m3u8(?:[?#]|$)/i.test(fallback)) hls.push(fallback);
            hls = hls.filter(function (url, i, all) { return httpUrl(url) && all.indexOf(url) === i; });
            var mp4 = options.mp4 || (/\.mp4(?:[?#]|$)/i.test(fallback) && fallback);

            function ready(url) { d.resolve({url: url, hls_type: 'native'}); }

            function nextMaster() {
                var master = hls.shift();
                if (!master) {
                    if (httpUrl(mp4)) return stream(mp4);
                    return fail('RUTUBE не отдал доступный плейлист этого ролика. Попробуйте другой результат.');
                }
                get(master, null, function (text) {
                    if (!/^\s*#EXTM3U/.test(text)) return nextMaster();
                    // Мастер нужен плееру для подключения отдельных звуковых дорожек и субтитров.
                    if (/#EXT-X-MEDIA:/.test(text) || !/#EXT-X-STREAM-INF:/.test(text)) return ready(master);
                    var target = parseInt(Lampa.Storage.field('video_quality_default'), 10) || 1080;
                    var variants = [];
                    var entry = /#EXT-X-STREAM-INF:([^\r\n]*)\r?\n([^#\r\n]+)/g;
                    var match;
                    while ((match = entry.exec(text))) {
                        var height = /RESOLUTION=\d+x(\d+)/i.exec(match[1]);
                        if (!height || !/avc[13]/i.test(match[1])) continue;
                        var child = $.trim(match[2]);
                        if (!httpUrl(child)) {
                            try { child = new URL(child, master).href; }
                            catch (_) { continue; }
                        }
                        if (httpUrl(child)) variants.push({height: Number(height[1]), url: child});
                    }
                    if (!variants.length) return ready(master);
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
                            else nextVariant();
                        }, 'text', nextVariant);
                    }
                    nextVariant();
                }, 'text', nextMaster);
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
            var url = vkStream(video.files || {});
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

    function videoNumbers(video) {
        var title = String(video.title || '');
        var compact = /\bs\s*0*(\d{1,3})[.\s_-]*e\s*0*(\d{1,4})\b/i.exec(title) ||
            /\b0*(\d{1,3})x0*(\d{1,4})\b/i.exec(title);
        var season = /(?:^|[^\d])0*(\d{1,3})\s*(?:-?й\s*)?сезон(?:а|е|ом|ы|ов)?/i.exec(title) ||
            /сезон(?:а|е|ом|ы|ов)?\s*[:№#-]?\s*0*(\d{1,3})/i.exec(title);
        var remaining = season ? title.slice(0, season.index) + ' ' + title.slice(season.index + season[0].length) : title;
        var episode = /(?:^|[^\d])0*(\d{1,4})\s*(?:-?я\s*)?сери(?:я|и|ю|ей|й)/i.exec(remaining) ||
            /сери(?:я|и|ю|ей|й)\s*[:№#-]?\s*0*(\d{1,4})/i.exec(remaining);
        var sn = Number(video.season || (compact && compact[1]) || (season && season[1]));
        var en = Number(video.episode || (compact && compact[2]) || (episode && episode[1]));
        return {season: sn > 0 && isFinite(sn) ? sn : null, episode: en > 0 && isFinite(en) ? en : null};
    }

    function ResultList(object) {
        var screen = this;
        var explorer = new Lampa.Explorer(object);
        var scroll = new Lampa.Scroll({mask: true, over: true});
        var pending = [];
        var lastFocus;
        var playRequest;
        var closed = false;
        var series = !!object.series;
        var seriesView = 'seasons';
        var seriesGeneration = 0;
        var seriesRequests = [];
        var initialResults = {};
        var initialErrors = {};
        var initialLoading = {};
        var chooserFocus;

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
                        !detail || detail.retryable !== false);
                }
            }).always(function () {
                var index = pending.indexOf(xhr);
                if (index >= 0) pending.splice(index, 1);
            });
            return xhr;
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

        function play(source, video, item) {
            if (playRequest || !current()) return;
            var details = item.find('.torrent-item__details');
            var previous = details.text();
            details.text('Открываем видео…');
            playRequest = request('/play', {source: source.id, id: video.id}, function (data) {
                if (!current() || Lampa.Controller.enabled().name !== 'content') return;
                var first = {url: data.url, title: video.title};
                if (data.hls_type) first.hls_type = data.hls_type;
                var useAndroid = data.hls_type === 'native' && Lampa.Platform.is('android') &&
                    window.AndroidJS && typeof window.AndroidJS.openPlayer === 'function' && Lampa.Player.runas;
                if (useAndroid) Lampa.Player.runas('android');
                try {
                    Lampa.Player.play(first);
                    Lampa.Player.playlist([first]);
                } finally {
                    if (useAndroid) Lampa.Player.runas('');
                }
            }, function (message) {
                if (current()) Lampa.Noty.show(message);
            });
            playRequest.always(function () {
                playRequest = null;
                if (!closed) details.text(previous);
            });
        }

        function search(source, section) {
            section.empty().append($('<div class="settings-param-title"></div>').text(source.name + ' · Поиск…'));
            request('/search', {source: source.id, q: object.search}, function (data) {
                section.empty().append($('<div class="settings-param-title"></div>').text(source.name));
                if (!data.items.length) {
                    section.append(row('Ничего не найдено', 'Повторить поиск', function () { search(source, section); }));
                }
                data.items.forEach(function (video) {
                    section.append(videoRow(source, video));
                });
                refreshFocus();
            }, function (message, retryable) {
                section.empty();
                if (retryable) {
                    section.append(row(source.name, message + ' Нажмите, чтобы повторить.', function () {
                        search(source, section);
                    }));
                } else {
                    section.append(row(source.name, message).removeClass('selector'));
                }
                refreshFocus();
            });
        }

        function cancelSeriesRequests() {
            if (playRequest) playRequest.abort();
            seriesGeneration++;
            var requests = seriesRequests;
            seriesRequests = [];
            requests.forEach(function (xhr) { xhr.abort(); });
        }

        function videoRow(source, video) {
            var info = [source.name];
            if (video.author) info.push(video.author);
            if (video.duration > 0) info.push(duration(video.duration));
            var item = row(video.title, info.join(' · '), function () { play(source, video, item); });
            return item;
        }

        function seriesSearch(source, query, callback) {
            var generation = seriesGeneration;
            var xhr = request('/search', {source: source.id, q: query}, function (data) {
                if (generation === seriesGeneration) callback(null, data.items || []);
            }, function (message, retryable) {
                if (generation === seriesGeneration) callback({message: message, retryable: retryable});
            });
            seriesRequests.push(xhr);
            xhr.always(function () {
                var index = seriesRequests.indexOf(xhr);
                if (index >= 0) seriesRequests.splice(index, 1);
            });
        }

        function renderSeasons() {
            if (seriesView !== 'seasons') return;
            var seasons = {};
            (object.movie && object.movie.seasons || []).forEach(function (s) {
                var n = Number(s.season_number);
                if (n > 0 && isFinite(n)) seasons[n] = true;
            });
            var count = parseInt(object.movie && object.movie.number_of_seasons, 10) || 0;
            for (var i = 1; i <= count; i++) seasons[i] = true;
            if (object.season > 0) seasons[object.season] = true;
            sources.forEach(function (source) {
                (initialResults[source.id] || []).forEach(function (video) {
                    var n = videoNumbers(video).season;
                    if (n) seasons[n] = true;
                });
            });
            var nums = Object.keys(seasons).map(Number).sort(function (a, b) { return a - b; });
            var focusedSeason = lastFocus && $(lastFocus).attr('data-showoff-season');
            if (focusedSeason) chooserFocus = Number(focusedSeason);
            scroll.body().empty();
            scroll.append($('<div class="settings-param-title"></div>').text('Выберите сезон'));
            nums.forEach(function (n) {
                var item = row('Сезон ' + n, 'Открыть результаты', function () { openSeason(n); });
                item.attr('data-showoff-season', n);
                scroll.append(item);
            });
            var unknown = sources.some(function (source) {
                return (initialResults[source.id] || []).some(function (v) { return !videoNumbers(v).season; });
            });
            if (unknown) scroll.append(row('Другие видео', 'Без указанного сезона', showUnknown));
            sources.forEach(function (source) {
                if (initialLoading[source.id]) scroll.append($('<div class="settings-param-title"></div>').text(source.name + ' · Поиск…'));
                else if (initialErrors[source.id]) {
                    var error = initialErrors[source.id];
                    var retry = row(source.name, error.message + (error.retryable ? ' Нажмите, чтобы повторить.' : ''), function () {
                        if (error.retryable) loadInitial(source);
                    });
                    if (!error.retryable) retry.removeClass('selector');
                    scroll.append(retry);
                }
            });
            if (!nums.length && !unknown && !sources.some(function (source) { return initialLoading[source.id] || initialErrors[source.id]; })) {
                scroll.append($('<div class="settings-param-title"></div>').text('Видео не найдены'));
            }
            if (chooserFocus) {
                var saved = scroll.render().find('[data-showoff-season="' + chooserFocus + '"]');
                if (saved.length) lastFocus = saved[0];
            }
            refreshFocus();
        }

        function loadInitial(source) {
            initialLoading[source.id] = true;
            delete initialErrors[source.id];
            renderSeasons();
            seriesSearch(source, object.seriesTitle, function (error, items) {
                initialLoading[source.id] = false;
                if (error) initialErrors[source.id] = error;
                else initialResults[source.id] = items;
                renderSeasons();
            });
        }

        function showUnknown() {
            cancelSeriesRequests();
            seriesView = 'unknown';
            scroll.body().empty();
            sources.forEach(function (source) {
                var items = (initialResults[source.id] || []).filter(function (v) { return !videoNumbers(v).season; });
                if (!items.length) return;
                scroll.append($('<div class="settings-param-title"></div>').text(source.name + ' · Без указанного сезона'));
                items.forEach(function (v) { scroll.append(videoRow(source, v)); });
            });
            lastFocus = null;
            refreshFocus();
        }

        function openSeason(n) {
            cancelSeriesRequests();
            seriesView = 'season';
            chooserFocus = n;
            scroll.body().empty();
            lastFocus = null;
            sources.forEach(function (source) {
                var section = $('<div></div>');
                scroll.append(section);
                function load() {
                    section.empty().append($('<div class="settings-param-title"></div>').text(source.name + ' · Сезон ' + n + ' · Поиск…'));
                    var query = object.seriesTitle + ' ' + n + ' сезон';
                    if (object.season === n && object.episode > 0) query += ' ' + object.episode + ' серия';
                    seriesSearch(source, query, function (error, items) {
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
                            section.append(videoRow(source, video));
                        });
                        if (!merged.length && !error) section.append(row('Ничего не найдено', 'Повторить поиск', load));
                        refreshFocus();
                    });
                }
                load();
            });
            refreshFocus();
        }

        this.create = function () {
            explorer.appendFiles(scroll.render());
            scroll.minus(explorer.render().find('.explorer__files-head'));
            if (series) {
                if (object.season > 0) openSeason(object.season);
                else sources.forEach(loadInitial);
            } else sources.forEach(function (source) {
                var section = $('<div></div>');
                scroll.append(section);
                search(source, section);
            });
            return this.render();
        };

        this.start = function () {
            Lampa.Controller.add('content', {
                toggle: focusList,
                up: function () {
                    if (Navigator.canmove('up')) Navigator.move('up');
                    else Lampa.Controller.toggle('head');
                },
                down: function () { Navigator.move('down'); },
                left: function () { Lampa.Controller.toggle('menu'); },
                back: function () {
                    if (series && seriesView !== 'seasons') {
                        cancelSeriesRequests();
                        seriesView = 'seasons';
                        lastFocus = null;
                        sources.forEach(function (source) {
                            if (!initialResults[source.id] && !initialErrors[source.id]) loadInitial(source);
                        });
                        renderSeasons();
                    } else Lampa.Activity.backward();
                }
            });
            Lampa.Controller.toggle('content');
        };

        this.pause = this.stop = function () {
            if (playRequest) playRequest.abort();
        };
        this.render = function (js) { return explorer.render(js); };
        this.destroy = function () {
            closed = true;
            cancelSeriesRequests();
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
            if (root.find('.view--showoff').length) return;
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
                    series: isSeries, seriesTitle: seriesTitle, season: season, episode: episode});
            });
            var torrent = root.find('.view--torrent').first();
            if (torrent.length) torrent.after(button);
            else root.find('.buttons--container, .full-start-new__buttons, .full-start__buttons').last().append(button);
        });
    }

    if (window.appready) install();
    else Lampa.Listener.follow('app', function (event) {
        if (event.type === 'ready') install();
    });
})();
