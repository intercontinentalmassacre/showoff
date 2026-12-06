/* Showoff — источник RUTUBE и VK Видео для Lampa */
(function () {
    'use strict';

    var base = "__SHOWOFF_BASE_URL__";
    var direct = base.indexOf("__SHOWOFF_") === 0 && window.ShowoffDirect;
    var sources = [{id: 'rutube', name: 'RUTUBE'}, {id: 'vk', name: 'VK Видео'}];

    function ResultList(object) {
        var screen = this;
        var explorer = new Lampa.Explorer(object);
        var scroll = new Lampa.Scroll({mask: true, over: true});
        var pending = [];
        var lastFocus;
        var playRequest;
        var closed = false;

        function current() {
            var active = Lampa.Activity.active();
            return !closed && active && active.activity === screen.activity;
        }

        function request(path, params, done, failed) {
            var server = direct ? direct.serverUrl() : base;
            var xhr = direct && !server ? direct.request(path, params) :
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
                Lampa.Player.play(first);
                Lampa.Player.playlist([first]);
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
                    var info = [source.name];
                    if (video.author) info.push(video.author);
                    if (video.duration > 0) info.push(duration(video.duration));
                    var item = row(video.title, info.join(' · '), function () { play(source, video, item); });
                    section.append(item);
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

        this.create = function () {
            explorer.appendFiles(scroll.render());
            scroll.minus(explorer.render().find('.explorer__files-head'));
            sources.forEach(function (source) {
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
                back: function () { Lampa.Activity.backward(); }
            });
            Lampa.Controller.toggle('content');
        };

        this.pause = this.stop = function () {
            if (playRequest) playRequest.abort();
        };
        this.render = function (js) { return explorer.render(js); };
        this.destroy = function () {
            closed = true;
            pending.slice().forEach(function (xhr) { xhr.abort(); });
            scroll.destroy();
            explorer.destroy();
        };
    }

    function install() {
        if (window.showoffInstalled) return;
        window.showoffInstalled = true;
        if (direct) direct.settings();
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
                if (context && context.season > 0) title += ' ' + context.season + ' сезон';
                if (context && context.episode > 0) title += ' ' + context.episode + ' серия';
                Lampa.Activity.push({component: 'showoff', url: '', movie: movie, search: title, title: title});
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
