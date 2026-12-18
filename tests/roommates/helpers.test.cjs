'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const helpers = require(path.resolve(__dirname, '../../roommate-helpers.js'));

function completeValues(overrides = {}) {
    return helpers.readValues({
        display_name: 'Abdulrahman', major: 'Software Engineering', year_of_study: '2',
        bio: 'I prefer a quiet home and tidy shared spaces.', budget_min: '80000', budget_max: '150000',
        move_in_date: '2026-11-10', stay_months: '6', preferred_area: 'Bostandyk', housing_type: 'shared',
        sleep_schedule: 'early', cleanliness: 'very_tidy', home_environment: 'quiet',
        smoking: 'non_smoker', guests: 'rarely', pets: 'no_pets', ...overrides
    });
}

test('blank numbers stay null rather than becoming zero', () => {
    const values = helpers.readValues({});
    assert.equal(values.profile.year_of_study, null);
    assert.equal(values.preferences.budget_min, null);
    assert.equal(values.preferences.stay_months, null);
});

test('a complete undergraduate profile can be published', () => {
    assert.deepEqual(helpers.validate(completeValues(), true), []);
    assert.ok(helpers.validate(completeValues({ year_of_study: '5' }), true).length);
    assert.ok(helpers.validate(completeValues({ year_of_study: '2.5' }), true).length);
});

test('partial private drafts are allowed but cannot be published', () => {
    const values = helpers.readValues({ housing_type: 'flexible' });
    assert.deepEqual(helpers.validate(values, false), []);
    assert.ok(helpers.validate(values, true).length);
});

test('budget errors and invalid calendar dates are caught', () => {
    for (const overrides of [
        { budget_min: '200000', budget_max: '100000' },
        { budget_min: '-1' }, { budget_max: 'Infinity' }, { budget_max: '150000.5' },
        { move_in_date: '2026-02-30' }, { stay_months: '61' }, { smoking: 'unknown' }
    ]) {
        assert.ok(helpers.validate(completeValues(overrides), true).length, JSON.stringify(overrides));
    }
});

test('legacy import ignores email, university and contact details', () => {
    const imported = helpers.legacyDraft({
        displayName: 'Abdulrahman', yearOfStudy: '2nd year', budget: '100000',
        contactEmail: 'private@example.org', university: 'Invented university',
        smoking: 'Prefer a smoke-free home', guests: 'Prefer no guests', stayLength: 'Long-term'
    });
    assert.equal(imported.year_of_study, 2);
    assert.equal(imported.budget_min, '100000');
    assert.equal(imported.smoking, '');
    assert.equal(imported.guests, '');
    assert.equal(imported.stay_months, '');
    assert.equal(Object.hasOwn(imported, 'contactEmail'), false);
    assert.equal(Object.hasOwn(imported, 'university'), false);
    assert.throws(() => helpers.legacyDraft([]));
});

test('date and money labels use stable display formats', () => {
    assert.equal(helpers.dateLabel('2026-11-10'), '10 Nov 2026');
    assert.equal(helpers.dateLabel(null), 'Not added');
    assert.equal(helpers.money(150000), '150,000 KZT');
});

function factor(key, score, weight) {
    return { key, label: key, score, weight, explanation: '' };
}

test('score bands split at 80 and 60', () => {
    assert.equal(helpers.scoreBand(92).key, 'strong');
    assert.equal(helpers.scoreBand(80).key, 'strong');
    assert.equal(helpers.scoreBand(79).key, 'good');
    assert.equal(helpers.scoreBand(60).key, 'good');
    assert.equal(helpers.scoreBand(59).key, 'fair');
    assert.equal(helpers.scoreBand(null).key, 'fair');
});

test('shared habits list at most three full agreements by weight', () => {
    const card = {
        sleep_schedule: 'early', cleanliness: 'very_tidy', home_environment: 'quiet', smoking: 'non_smoker', pets: 'no_pets',
        comparison: { factors: [
            factor('budget', 100, 25), factor('pets', 100, 5), factor('sleep_schedule', 100, 10),
            factor('cleanliness', 100, 10), factor('home_environment', 50, 10), factor('smoking', 100, 10)
        ] }
    };
    const habits = helpers.sharedHabits(card);
    assert.equal(habits.length, 3);
    assert.ok(!habits.includes('Quiet home'));
    assert.ok(!habits.includes('No pets'));
});

test('the honest difference names the weakest factor in plain words', () => {
    const mine = { budget_min: 80000, budget_max: 100000, move_in_date: '2026-09-01', stay_months: 12 };
    const card = { budget_min: 90000, budget_max: 150000, comparison: { factors: [factor('budget', 40, 25), factor('sleep_schedule', 100, 10)] } };
    assert.equal(helpers.biggestDifference(card, mine), 'Budget overlaps by only 10,000 KZT.');

    const apart = { budget_min: 120000, budget_max: 150000, comparison: { factors: [factor('budget', 0, 25)] } };
    assert.match(helpers.biggestDifference(apart, mine), /don't overlap/);

    const late = { move_in_date: '2026-09-21', comparison: { factors: [factor('move_in_date', 50, 15)] } };
    assert.equal(helpers.biggestDifference(late, mine), 'Move-in dates are 20 days apart.');

    const same = { comparison: { factors: [factor('budget', 100, 25), factor('pets', null, 5)] } };
    assert.equal(helpers.biggestDifference(same, mine), null);
});

test('sorting returns a copy in the chosen order', () => {
    const cards = [
        { user_id: 'a', budget_min: 90000, move_in_date: '2026-10-01', updated_at: '2026-12-01', comparison: { score: 70 } },
        { user_id: 'b', budget_min: 60000, move_in_date: '2026-09-03', updated_at: '2026-12-10', comparison: { score: 90 } },
        { user_id: 'c', budget_min: null, move_in_date: '2026-12-01', updated_at: '2026-11-01', comparison: { score: 50 } }
    ];
    const ids = list => list.map(card => card.user_id).join('');
    assert.equal(ids(helpers.sortMatches(cards, 'best')), 'bac');
    assert.equal(ids(helpers.sortMatches(cards, 'newest')), 'bac');
    assert.equal(ids(helpers.sortMatches(cards, 'budget')), 'bac');
    assert.equal(ids(helpers.sortMatches(cards, 'move_in', { move_in_date: '2026-09-01' })), 'bac');
    assert.equal(ids(cards), 'abc');
});

test('completion reports a percent and the missing fields', () => {
    const full = completeValues();
    const flat = { ...full.profile, ...full.preferences };
    assert.deepEqual(helpers.completion(flat), { percent: 100, missing: [] });
    const partial = helpers.completion({ ...flat, bio: '', move_in_date: null });
    assert.equal(partial.percent, 78);
    assert.deepEqual(partial.missing.map(item => item.key), ['bio', 'move_in_date']);
    const extra = helpers.completion(flat, [{ key: 'photo', label: 'Photo', done: () => false }]);
    assert.equal(extra.percent, 90);
});
