'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, 'showoff.js'), 'utf8');
const start = source.indexOf('    function episodeParts(video) {');
const end = source.indexOf('    var watchedStorage', start);
assert.ok(start >= 0 && end > start, 'Title helpers are present');
const {prepareTitleMatcher, cardTitles, episodeUploadPart} = vm.runInNewContext(source.slice(start, end) +
    '\n({prepareTitleMatcher, cardTitles, episodeUploadPart})');

function check(object, accepted, rejected) {
    const matches = prepareTitleMatcher(object);
    for (const title of accepted) assert.equal(matches({title}), true, title);
    for (const title of rejected) assert.equal(matches({title}), false, title);
}

const james = {
    series: true,
    seriesTitle: 'Джеймс Мэй: О, повар!',
    movie: {
        name: 'Джеймс Мэй: О повар!',
        original_name: 'James May: Oh Cook!',
        aliases: ['James May', 'Cook'],
    },
};

check(james, [
    'JAMES MAY — Oh.Cook! S01E02',
    'Джеймс Мэй  О, повар! 1 Сезон  2 Серия / 1 Часть',
    'Джеймс Мей: О-повар! 1 сезон 3 серия / 4 часть',
    '«Oh Cook!»',
    'Сезон 1, серия 2 | Oh Cook!',
    'Oh Cook! — 1 сезон, 2 серия',
    'О, повар! 1 сезон, 2 серия',
], [
    'Джеймс Мэй: Наш человек в Японии - 1 серия / James May Our Man In Japan (озвучка Jaskier)',
    'James May\'s Cars of the People - S1E1 1080p (ENG+RUS)',
    '...Джеймс Мэй... Сезон 1, серия 2',
    'James Cook | Road to Joy',
    'Cook S01E02',
    'How I Cook 20 Healthy Meals in 1 HOUR',
    'Как приготовить пасту #James #May #Oh #Cook',
    'Соус за 5 минут #James May: Oh Cook!',
    'Разбор Джеймс Мэй: О, повар! S01E02',
    'James May: Oh Cook | Teaser Trailer | Amazon Originals',
    'Советуем: Oh Cook! и другие передачи',
]);

const sopranos = {
    series: true,
    movie: {
        name: 'Клан Сопрано',
        original_name: 'The Sopranos',
        alternative_titles: {
            results: [{iso_3166_1: 'FR', title: 'Les Soprano'}, {iso_3166_1: 'RU', title: 'Сопрано'}],
        },
        translations: {translations: [{iso_639_1: 'es', data: {name: 'Los Soprano'}}]},
    },
};

check(sopranos, [
    'Сопрано. Сезон 1. Серия 1',
    'Сопрано 1 сезон 1 — 13 серия , сериал драма , криминал 1999',
    '🎬 Клан Сопрано 1 сезон 13 серия (сериал 1999 – 2007) - FullHD 📽',
    '[Wolraen] - КЛАН СОПРАНО, 1 СЕЗОН, 2 СЕРИЯ (Доставай Вазелин Эдуардо, Щас будет больно)',
    'Клан Сопрано 2 сезон 3 серия — «Реакция»',
    'Клан Сопрано — 2 сезон 3 серия «Разбор серии»',
    'The Sopranos (1999) S01E01',
    'Les Soprano S01E01',
    'Los Soprano S01E01',
], [
    'МЕНТАЛИСТ, 1 сезон, 1 серия',
    'Менталист S01E01 | Клан Сопрано',
    'Клан Олимпия 1 сезон 1 серия',
    'Клан Сопрано — 2 сезон 3 серия / Разбор серии',
    'Клан Сопрано — 2 сезон 3 серия / Анализ эпизода',
    'Клан Сопрано — 2 сезон 3 серия, пересказ',
    'Почему 2 сезон считают лучшим | Клан Сопрано',
    'Почему Клан Сопрано лучше чем Во Все Тяжкие?',
    'The Sopranos S02E03 | Reaction',
    'THE SOPRANOS | S02E03 REVIEW',
    'The Sopranos Recap',
    'The Sopranos S02E03 | Breakdown',
    'The Sopranos ending explained',
    'Сопрано S01E01 Пилот - Разбор с Дементием',
    'Клан Сопрано 2 сезон 5 серия (моменты)',
    'Саундтрек к сериалу "Клан сопрано"',
    'Клан Сопрано: S02E03 #рекап',
    'Сопрано — Русский трейлер (сериал 1999–2007) / The Sopranos',
    'Менталист #Клан #Сопрано',
]);

assert.deepEqual(Array.from(cardTitles(sopranos, ['RU', 'US', 'EN'])), ['Клан Сопрано', 'The Sopranos', 'Сопрано']);
assert.deepEqual(Array.from(cardTitles({series: false, search: 'Один дома'})), ['Один дома']);

check({series: true, card: {name: 'Клан Сопрано', original_name: 'The Sopranos'}}, [
    'Сопрано. Сезон 2. Серия 3',
    'Sopranos S01E02',
], ['Тони Сопрано: лучшие моменты', 'Сопранотерия S01E02']);

check({series: true, movie: {name: 'Реакция'}}, [
    'Реакция S01E02',
    'Сериал Реакция | 2 сезон',
], [
    'Реакция на «Реакция» S01E02',
    'Реакция S01E02 — реакция на серию',
]);

check({series: true, movie: {name: 'Кухня'}}, [
    'КУХНЯ 1 сезон 1 серия',
    'S01E01 | Кухня',
    'Кухня — Завтрак (2 сезон, 1 серия)',
], [
    'Кухня из Леруа Мерлен',
    'Кухня «Отеля Элеон», 1 сезон, 1 серия',
    'Другая кухня 2 сезон 3 серия',
    'Кухняшоу 1 сезон 1 серия',
]);

check({series: false, movie: {title: 'Один дома', original_title: 'Home Alone', release_date: '1990-11-16'}}, [
    'Один дома (1990) – фильм',
    'Home Alone (1990) Full Movie',
    'Один дома — Home Alone (1990)',
    'Один дома 1',
], [
    'ПРЯМОЙ ЭФИР ТЕЛЕКАНАЛА ЗАГОРОДНЫЙ',
    'Один дома — прямой эфир телеканала Загородный',
    'Один дома 2: Затерянный в Нью-Йорке',
    'Home Alone II (1992)',
    'Один дома 2 / Home Alone',
    'Home Alone: Lost in New York (1992)',
    'Один дома (2021) | Home Sweet Home Alone',
    'Один дома [2021]',
    'Home Alone 2021',
    'Home Alone Christmas',
    'Один дома (1990) трейлер',
    'Home Alone (1990) Trailer',
    'Один дома (1990) фрагмент',
    'Один дома: разбор фильма',
    'Интерстеллар (2014) | Один дома',
    'Менталист / Один дома (1990)',
    'Я один дома у мамы',
    'Другой фильм #Один #дома',
]);

check({series: false, movie: {title: 'Прямой эфир'}}, [
    'Прямой эфир (фильм, 2022)',
], ['Прямой эфир телеканала Загородный']);

check({series: false, movie: {title: 'Оно', original_title: 'It'}}, [
    'Оно (2017) фильм',
    'IT (2017) — full movie',
], ['It Chapter Two', 'Can you fix it?', 'Оно-то и произошло', 'Business IT Trends']);

check({series: true, movie: {name: 'Café & Étoiles'}}, [
    'CAFE / Étoiles S01E02',
], ['Cafeteria & Étoiles S01E02']);

const fullEpisodes = prepareTitleMatcher({series: true, movie: {name: 'Клан Сопрано', episode_run_time: [52, 56]}});
assert.equal(fullEpisodes({title: 'Клан Сопрано — 2 сезон 3 серия', duration: 54 * 60}), true);
assert.equal(fullEpisodes({title: 'Клан Сопрано — 2 сезон 3 серия', duration: 230}), false);
assert.equal(fullEpisodes({title: 'Клан Сопрано — 2 сезон 3 серия / 1 часть', duration: 230}), true);
assert.equal(fullEpisodes({title: 'Клан Сопрано 2 сезон все серии', duration: 41000}), true);
assert.equal(fullEpisodes({title: 'Клан Сопрано 2 сезон все серии', duration: 230}), false);
assert.equal(fullEpisodes({title: 'Клан Сопрано — 2 сезон 3 серия'}), true);
assert.equal(episodeUploadPart({title: 'Джеймс Мэй 1 Сезон 2 Серия / 6 Часть', duration: 183}, 0), true);
assert.equal(episodeUploadPart({title: 'Доктор Кто S02E03 / Part 1', duration: 48 * 60}, 16 * 60), false);
assert.equal(episodeUploadPart({title: 'Доктор Кто S02E03 | Part 1'}, 0), false);
assert.equal(episodeUploadPart({title: 'Доктор Кто S02E03 / Part 1 of 2'}, 0), true);

const shortSeries = prepareTitleMatcher({series: true, movie: {name: 'Короткий сериал', episode_run_time: [3]}});
assert.equal(shortSeries({title: 'Короткий сериал S01E02', duration: 180}), true);
const feature = prepareTitleMatcher({series: false, movie: {title: 'Один дома', runtime: 103}});
assert.equal(feature({title: 'Один дома', duration: 6174}), true);
assert.equal(feature({title: 'Один дома', duration: 188}), false);

const legacyRegExp = function (pattern, flags) {
    if (pattern.includes('\\p{')) throw new SyntaxError('No Unicode property escapes');
    return new RegExp(pattern, flags);
};
const legacy = vm.runInNewContext(source.slice(start, end) + '\n({prepareTitleMatcher})', {RegExp: legacyRegExp});
assert.equal(legacy.prepareTitleMatcher(james)({title: 'Джеймс Мей: О, Повар! S01E02'}), true);

console.log('Series title match tests passed');
