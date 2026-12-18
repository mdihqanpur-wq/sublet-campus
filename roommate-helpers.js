(function () {
    'use strict';

    const choices = Object.freeze({
        housing_type: { flexible: 'Flexible', shared: 'Shared apartment', private_room: 'Private room', dormitory: 'Dormitory', studio: 'Studio / apartment' },
        sleep_schedule: { early: 'Early nights', late: 'Late nights', flexible: 'Flexible' },
        cleanliness: { very_tidy: 'Very tidy', moderate: 'Moderately tidy', relaxed: 'Relaxed' },
        home_environment: { quiet: 'Mostly quiet', balanced: 'A balance of quiet and social time', social: 'Social and lively' },
        smoking: { non_smoker: 'Non-smoker', smoker: 'Smoker', prefer_not_to_say: 'Prefer not to say' },
        guests: { rarely: 'Rarely', sometimes: 'Sometimes', often: 'Often' },
        pets: { no_pets: 'No pets preferred', pets_welcome: 'Pets are welcome', has_pet: 'I have a pet', prefer_not_to_say: 'Prefer not to say' }
    });

    const profileFields = ['display_name', 'major', 'year_of_study', 'bio'];
    const preferenceFields = [
        'budget_min', 'budget_max', 'move_in_date', 'stay_months', 'preferred_area',
        'housing_type', 'sleep_schedule', 'cleanliness', 'home_environment', 'smoking', 'guests', 'pets'
    ];

    function optionalNumber(value) {
        return String(value ?? '').trim() === '' ? null : Number(value);
    }

    function readValues(raw) {
        const profile = {};
        const preferences = {};
        for (const key of profileFields) {
            profile[key] = key === 'year_of_study' ? optionalNumber(raw[key]) : String(raw[key] ?? '').trim();
        }
        for (const key of preferenceFields) {
            const value = String(raw[key] ?? '').trim();
            if (['budget_min', 'budget_max', 'stay_months'].includes(key)) {
                preferences[key] = optionalNumber(value);
            } else if (key === 'move_in_date' || Object.hasOwn(choices, key)) {
                preferences[key] = value || null;
            } else {
                preferences[key] = value;
            }
        }
        return { profile, preferences };
    }

    function validate(values, publish) {
        const { profile, preferences } = values;
        const errors = [];
        if (profile.display_name.length > 60 || profile.major.length > 100 || profile.bio.length > 500) {
            errors.push('Check the length of your name, major and introduction.');
        }
        if (profile.year_of_study !== null && (!Number.isInteger(profile.year_of_study) || profile.year_of_study < 1 || profile.year_of_study > 4)) {
            errors.push('Choose a year from 1 to 4.');
        }
        for (const key of ['budget_min', 'budget_max']) {
            const amount = preferences[key];
            if (amount !== null && (!Number.isInteger(amount) || amount < 0 || amount > 100000000)) {
                errors.push('Enter whole-number budgets between 0 and 100,000,000 KZT.');
                break;
            }
        }
        if (preferences.budget_min !== null && preferences.budget_max !== null && preferences.budget_min > preferences.budget_max) {
            errors.push('Your minimum budget cannot be higher than your maximum.');
        }
        if (preferences.stay_months !== null && (!Number.isInteger(preferences.stay_months) || preferences.stay_months < 1 || preferences.stay_months > 60)) {
            errors.push('Choose a stay between 1 and 60 months.');
        }
        if (preferences.move_in_date) {
            const date = new Date(preferences.move_in_date + 'T00:00:00Z');
            if (!/^\d{4}-\d{2}-\d{2}$/.test(preferences.move_in_date) || !Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== preferences.move_in_date) {
                errors.push('Enter a valid move-in date.');
            }
        }
        for (const [key, labels] of Object.entries(choices)) {
            if (preferences[key] !== null && !Object.hasOwn(labels, preferences[key])) {
                errors.push('Choose a valid answer for each lifestyle field.');
                break;
            }
        }
        if (preferences.preferred_area.length > 100) errors.push('Keep the area name under 100 characters.');
        if (publish) {
            const complete = profile.display_name && profile.year_of_study && profile.bio.length >= 10
                && preferences.budget_min !== null && preferences.budget_max > 0
                && preferences.move_in_date && preferences.stay_months
                && ['sleep_schedule', 'cleanliness', 'home_environment', 'smoking', 'guests', 'pets'].every(key => preferences[key]);
            if (!complete) errors.push('Complete your introduction, year, budget, dates and lifestyle before publishing.');
        }
        return [...new Set(errors)];
    }

    function legacyDraft(saved) {
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Invalid draft');
        const years = { '1st year': 1, '2nd year': 2, '3rd year': 3, '4th year': 4 };
        const sleep = { 'Flexible': 'flexible', 'Early sleeper / early riser': 'early', 'Night owl': 'late' };
        const cleanliness = { 'Moderately tidy': 'moderate', 'Very tidy': 'very_tidy', 'Relaxed': 'relaxed' };
        const environment = { 'Some noise is fine': 'balanced', 'Mostly quiet': 'quiet', 'Social and lively': 'social' };
        const smoking = { 'Non-smoker': 'non_smoker', 'Smoker': 'smoker', 'Prefer not to say': 'prefer_not_to_say' };
        const pets = { 'No pets preferred': 'no_pets', 'Pets are fine': 'pets_welcome', 'I have a pet': 'has_pet', 'Prefer not to say': 'prefer_not_to_say' };
        const housing = { 'Flexible': 'flexible', 'Shared apartment': 'shared', 'Private room': 'private_room', 'Dormitory': 'dormitory', 'Studio / apartment': 'studio' };
        return {
            display_name: String(saved.displayName || ''), major: String(saved.major || ''),
            year_of_study: years[saved.yearOfStudy] || '', bio: String(saved.bio || ''),
            budget_min: saved.budget ?? '', budget_max: saved.budget ?? '',
            stay_months: { '6 months': 6, '12 months': 12 }[saved.stayLength] || '',
            preferred_area: String(saved.area || ''), housing_type: housing[saved.housingType] || 'flexible',
            sleep_schedule: sleep[saved.sleep] || '', cleanliness: cleanliness[saved.cleanliness] || '',
            home_environment: environment[saved.environment] || '', smoking: smoking[saved.smoking] || '',
            guests: { 'Rarely': 'rarely', 'Sometimes': 'sometimes', 'Often': 'often' }[saved.guests] || '',
            pets: pets[saved.pets] || ''
        };
    }

    function money(value) {
        return Number(value).toLocaleString('en-US') + ' KZT';
    }

    function dateLabel(value) {
        const date = new Date(String(value) + 'T00:00:00Z');
        return Number.isFinite(date.valueOf())
            ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(date)
            : 'Not added';
    }


    // Short chip text for each lifestyle answer, used on match cards.
    const habitLabels = Object.freeze({
        sleep_schedule: { early: 'Early riser', late: 'Night owl', flexible: 'Flexible hours' },
        cleanliness: { very_tidy: 'Very tidy', moderate: 'Fairly tidy', relaxed: 'Relaxed about mess' },
        home_environment: { quiet: 'Quiet home', balanced: 'Quiet and social', social: 'Social home' },
        smoking: { non_smoker: 'No smoking', smoker: 'Smoker' },
        guests: { rarely: 'Few guests', sometimes: 'Guests sometimes', often: 'Guests often' },
        pets: { no_pets: 'No pets', pets_welcome: 'Pet friendly', has_pet: 'Has a pet' }
    });
    const habitKeys = Object.keys(habitLabels);

    function scoreBand(score) {
        const value = Number(score) || 0;
        if (value >= 80) return { key: 'strong', label: 'Strong match' };
        if (value >= 60) return { key: 'good', label: 'Good match' };
        return { key: 'fair', label: 'Fair match' };
    }

    // The three strongest habits both students share, highest weight first.
    function sharedHabits(card) {
        const factors = card.comparison?.factors || [];
        return factors
            .filter(factor => habitKeys.includes(factor.key) && factor.score === 100 && habitLabels[factor.key][card[factor.key]])
            .sort((a, b) => b.weight - a.weight)
            .slice(0, 3)
            .map(factor => habitLabels[factor.key][card[factor.key]]);
    }

    // The single weakest compared factor, described in plain words.
    // Returns null when every compared factor fully agrees.
    function biggestDifference(card, mine) {
        const factors = (card.comparison?.factors || []).filter(factor => factor.score !== null && factor.score < 100);
        if (!factors.length) return null;
        factors.sort((a, b) => a.score - b.score || b.weight - a.weight);
        const factor = factors[0];
        if (factor.key === 'budget' && mine) {
            const overlap = Math.min(card.budget_max, mine.budget_max) - Math.max(card.budget_min, mine.budget_min);
            return overlap < 0
                ? `Budgets don't overlap. Theirs is ${money(card.budget_min)} to ${money(card.budget_max)}.`
                : `Budget overlaps by only ${money(overlap)}.`;
        }
        if (factor.key === 'move_in_date' && mine?.move_in_date && card.move_in_date) {
            const days = Math.round(Math.abs(new Date(card.move_in_date) - new Date(mine.move_in_date)) / 86400000);
            return `Move-in dates are ${days} days apart.`;
        }
        if (factor.key === 'stay_months' && mine?.stay_months && card.stay_months) {
            return `They plan to stay ${card.stay_months} months. You plan ${mine.stay_months}.`;
        }
        const theirs = choices[factor.key]?.[card[factor.key]];
        const yours = choices[factor.key]?.[mine?.[factor.key]];
        if (theirs && yours) return `${factor.label}: ${theirs.toLowerCase()} for them, ${yours.toLowerCase()} for you.`;
        return `${factor.label} differs.`;
    }

    function daysBetween(first, second) {
        return Math.abs(new Date(first) - new Date(second)) / 86400000;
    }

    // Sorts a copy. "best" keeps the server's score order.
    function sortMatches(cards, sort, mine) {
        const list = [...cards];
        if (sort === 'newest') list.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
        if (sort === 'move_in' && mine?.move_in_date) {
            list.sort((a, b) => daysBetween(a.move_in_date, mine.move_in_date) - daysBetween(b.move_in_date, mine.move_in_date));
        }
        if (sort === 'budget') list.sort((a, b) => (a.budget_min ?? Infinity) - (b.budget_min ?? Infinity));
        if (sort === 'best') list.sort((a, b) => (b.comparison?.score ?? 0) - (a.comparison?.score ?? 0));
        return list;
    }

    // Which shared fields are filled. Each check links to the field to fix.
    const completionChecks = [
        { key: 'display_name', label: 'Display name', done: values => Boolean(String(values.display_name || '').trim()) },
        { key: 'year_of_study', label: 'Year of study', done: values => Boolean(values.year_of_study) },
        { key: 'major', label: 'Major', done: values => Boolean(String(values.major || '').trim()) },
        { key: 'bio', label: 'Introduction', done: values => String(values.bio || '').trim().length >= 10 },
        { key: 'budget_min', label: 'Budget', done: values => values.budget_min != null && values.budget_max > 0 },
        { key: 'move_in_date', label: 'Move-in date', done: values => Boolean(values.move_in_date) },
        { key: 'stay_months', label: 'Length of stay', done: values => Boolean(values.stay_months) },
        { key: 'preferred_area', label: 'Preferred area', done: values => Boolean(String(values.preferred_area || '').trim()) },
        { key: 'sleep_schedule', label: 'Lifestyle answers', done: values => habitKeys.every(key => values[key]) }
    ];

    function completion(values, extraChecks = []) {
        const checks = [...completionChecks, ...extraChecks];
        const missing = checks.filter(check => !check.done(values)).map(({ key, label }) => ({ key, label }));
        return { percent: Math.round(((checks.length - missing.length) / checks.length) * 100), missing };
    }

    const exports = {
        choices, profileFields, preferenceFields, readValues, validate, legacyDraft, money, dateLabel,
        habitLabels, scoreBand, sharedHabits, biggestDifference, sortMatches, completion
    };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = exports;
    } else {
        window.RoommateHelpers = exports;
    }
})();
