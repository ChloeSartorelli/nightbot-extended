// Portal page for UwU: /c/<community>/uwu
import {
    Form,
    breadcrumbs,
    errorSummary,
    fieldAttributes,
    fieldError,
    fieldErrorMessage,
    page,
} from '../../portal/pages/layout.jsx';
import { featureHelpLinks, featureOffBanner } from '../../portal/pages/feature-help.jsx';
import { setFlash } from '../../portal/flash.js';
import { readForm } from '../../portal/http.js';
import { MAX_LINE_LENGTH, MAX_LIST_LINES, NUMBER_FIELDS, getUwuSettings, resetUwuSettings, saveUwuSettings } from './store.js';

const uwuUrl = (communityId) => `/c/${communityId}/uwu`;

const LABELS = {
    faceChance: 'Chance of a face (%)',
    actionChance: 'Chance of an action when there is no face (%)',
    uwuChance: 'Chance of UwU or OwO when there is no face or action (%)',
    minPunctuation: 'Fewest repeated punctuation marks',
    maxPunctuation: 'Most repeated punctuation marks',
};
const LIST_HINT = `Use up to ${MAX_LIST_LINES} lines. Each line can have up to ${MAX_LINE_LENGTH} characters.`;
const LIST_FIELDS = [
    { name: 'faces', label: 'Faces', hint: 'One per line.' },
    { name: 'actions', label: 'Actions', hint: 'One per line. The bot puts * around the action.' },
    { name: 'replacements', label: 'Replacements', hint: 'One per line, as word=replacement.' },
    { name: 'keepWords', label: 'Words to leave alone', hint: 'One per line.' },
];

const inputId = (name) => `uwu-${name}`;
const hintId = (name) => `uwu-${name}-hint`;

// Adds the UwU page. The portal mounts it at /c/:community/uwu. Routes:
//   GET  /          the page
//   POST /settings  save the settings
//   POST /reset     delete the settings, so the defaults apply again
// Opening the page adds the community's row of default settings if it is missing.
export function portal(app) {
    app.get('/', (c) => showUwu(c));
    app.post('/settings', saveSettings);
    app.post('/reset', resetSettings);
}

async function saveSettings(c) {
    const community = c.get('community');
    const form = await readForm(c);
    const typed = {};
    for (const name of [...Object.keys(NUMBER_FIELDS), ...LIST_FIELDS.map((field) => field.name)]) {
        typed[name] = form.get(name) ?? '';
    }
    const result = await saveUwuSettings(c.env.DB, community.id, typed);
    if (result.errors) {
        const errors = [];
        const labels = { ...LABELS, ...Object.fromEntries(LIST_FIELDS.map((field) => [field.name, field.label])) };
        for (const [name, label] of Object.entries(labels)) {
            if (result.errors[name]) {
                errors.push(fieldError(inputId(name), label, result.errors[name]));
            }
        }
        return showUwu(c, { errors, typed, status: 400 });
    }
    setFlash(c, 'success', 'The UwU settings are saved.');
    return c.redirect(uwuUrl(community.id), 303);
}

async function resetSettings(c) {
    const community = c.get('community');
    await resetUwuSettings(c.env.DB, community.id);
    setFlash(c, 'success', 'The UwU settings are back to the defaults.');
    return c.redirect(uwuUrl(community.id), 303);
}

function readOnlyList(title, items) {
    return (
        <>
            <h3>{title}</h3>
            {items.length === 0 ? <p>None.</p> : <ul>{items.map((item) => <li>{item}</li>)}</ul>}
        </>
    );
}

function readOnlySettings(settings) {
    const replacements = [...settings.replacements].map(([word, replacement]) => `${word}=${replacement}`);
    return (
        <>
            <ul>
                {Object.keys(NUMBER_FIELDS).map((name) => <li>{LABELS[name]}: {settings[name]}</li>)}
            </ul>
            {readOnlyList('Faces', settings.faces)}
            {readOnlyList('Actions', settings.actions)}
            {readOnlyList('Replacements', replacements)}
            {readOnlyList('Words to leave alone', settings.keepWords)}
        </>
    );
}

// `values` are the numbers and list texts to show in the fields.
function settingsForm(community, values, errors) {
    return (
        <Form class="stacked" method="post" action={`${uwuUrl(community.id)}/settings`}>
            {errorSummary(errors)}
            {Object.entries(NUMBER_FIELDS).map(([name, { min, max }]) => (
                <>
                    <label>
                        {LABELS[name]}
                        <input
                            type="number"
                            name={name}
                            min={min}
                            max={max}
                            step="1"
                            value={values[name]}
                            required
                            {...fieldAttributes(errors, inputId(name), hintId(name))}
                        />
                    </label>
                    <p class="muted" id={hintId(name)}>Use a whole number from {min} to {max}.</p>
                    {fieldErrorMessage(errors, inputId(name))}
                </>
            ))}
            {LIST_FIELDS.map(({ name, label, hint }) => (
                <>
                    <label>
                        {label}
                        <textarea name={name} rows="8" {...fieldAttributes(errors, inputId(name), hintId(name))}>{values[name]}</textarea>
                    </label>
                    <p class="muted" id={hintId(name)}>{hint} {LIST_HINT}</p>
                    {fieldErrorMessage(errors, inputId(name))}
                </>
            ))}
            <button type="submit">Save</button>
        </Form>
    );
}

function resetForm(community) {
    return (
        <Form method="post" action={`${uwuUrl(community.id)}/reset`}>
            <button type="submit" aria-describedby="uwu-reset-hint">Reset all settings to defaults</button>
            <p class="muted" id="uwu-reset-hint">This deletes the settings of this community. The defaults apply again.</p>
        </Form>
    );
}

// `errors` and `typed` are the field errors and the values of the form after a refused save.
async function showUwu(c, { errors = [], typed = null, status = 200 } = {}) {
    const community = c.get('community');
    const isOn = c.get('featureIsOn');
    const settings = await getUwuSettings(c.env.DB, community.id);
    const values = typed ?? {
        faceChance: settings.faceChance,
        actionChance: settings.actionChance,
        uwuChance: settings.uwuChance,
        minPunctuation: settings.minPunctuation,
        maxPunctuation: settings.maxPunctuation,
        ...settings.text,
    };
    return page(c, 'UwU', (
        <>
            {breadcrumbs([{ text: community.name, href: `/c/${community.id}` }, { text: 'UwU' }])}
            <h1>UwU</h1>
            {isOn ? null : featureOffBanner(c, c.get('feature'))}
            <p>{featureHelpLinks(community.id, c.get('feature'))}</p>
            <h2>Settings</h2>
            {isOn ? settingsForm(community, values, errors) : readOnlySettings(settings)}
            {isOn ? resetForm(community) : null}
        </>
    ), status);
}
