// The feature registry. A feature is one folder under src/features/. The list below holds them.
// The rules and an example are in docs/04_adding-a-feature.md.
import { RESERVED_COMMUNITY_PATHS, SLUG_PATTERN } from '../portal/slugs.js';
import { PROVIDER_NAMES } from '../nightbot.js';
import clip from './clip/index.js';
import quotes from './quotes/index.js';
import uwu from './uwu/index.js';

const FEATURES = [
    quotes,
    clip,
    uwu,
];

// A route of a feature's own app, as "METHOD /path".
const ROUTE_PATTERN = /^(GET|POST) \/[a-z0-9/-]*$/;

function isRouteList(routes) {
    return Array.isArray(routes) && routes.every((route) => typeof route === 'string' && ROUTE_PATTERN.test(route));
}

function isNonEmptyString(value) {
    return typeof value === 'string' && value !== '';
}

function isProviderList(value) {
    return Array.isArray(value)
        && value.length > 0
        && new Set(value).size === value.length
        && value.every((item) => Object.hasOwn(PROVIDER_NAMES, item));
}

// Checks the fields that the setup and usage pages read.
function checkHelpFields(name, command) {
    if (command.query !== undefined && !isNonEmptyString(command.query)) {
        throw new Error(`Command "${name}" query must be a non-empty string when it is present.`);
    }
    for (const field of ['usage', 'description']) {
        if (!isNonEmptyString(command[field])) {
            throw new Error(`Command "${name}" must have a ${field} string.`);
        }
    }
    const validExamples = Array.isArray(command.examples) && command.examples.every((example) => (
        typeof example?.input === 'string' && typeof example?.reply === 'string'
    ));
    if (!validExamples) {
        throw new Error(`Command "${name}" must have an examples list of { input, reply } strings.`);
    }
}

// Checks a list of features. Returns { features, actions }:
//   features: object of id -> feature, for the portal.
//   actions:  object of action name -> the command's fields and featureId, for the chat API.
//             featureId is the id of the feature that owns the action.
// Throws if an id is invalid, reserved, or used twice;
// if an action name is invalid or used twice;
// if an action is not { modOnly: boolean, run: function }; if its help fields are missing or invalid
// (usage, description, examples, and the optional query);
// if platforms is present and is not a list of one or more different provider ids;
// if portal is not a function;
// or if availableWhenOff is present and is not a list of "GET /path" or "POST /path" strings.
export function buildRegistry(list) {
    const features = Object.create(null);
    const actions = Object.create(null);

    for (const feature of list) {
        if (typeof feature.id !== 'string' || !SLUG_PATTERN.test(feature.id)) {
            throw new Error(`Feature id "${feature.id}" must match ${SLUG_PATTERN}.`);
        }
        if (RESERVED_COMMUNITY_PATHS.includes(feature.id)) {
            throw new Error(`Feature id "${feature.id}" is reserved.`);
        }
        if (feature.id in features) {
            throw new Error(`Feature id "${feature.id}" is used more than once.`);
        }
        features[feature.id] = feature;

        for (const [name, action] of Object.entries(feature.commands ?? {})) {
            // The name goes in the Nightbot message as action=<name>.
            if (!SLUG_PATTERN.test(name)) {
                throw new Error(`Command "${name}" must match ${SLUG_PATTERN}.`);
            }
            if (name in actions) {
                throw new Error(`Command "${name}" is used more than once.`);
            }
            if (typeof action.modOnly !== 'boolean' || typeof action.run !== 'function') {
                throw new Error(`Command "${name}" must have a boolean modOnly and a run function.`);
            }
            if (action.platforms !== undefined && !isProviderList(action.platforms)) {
                throw new Error(`Command "${name}" platforms must be a non-empty list of provider ids without repeats when it is present.`);
            }
            checkHelpFields(name, action);
            actions[name] = { ...action, featureId: feature.id };
        }

        if (feature.portal !== undefined && typeof feature.portal !== 'function') {
            throw new Error(`Feature "${feature.id}" portal must be a function.`);
        }
        const routes = feature.availableWhenOff;
        if (routes !== undefined && !isRouteList(routes)) {
            throw new Error(`Feature "${feature.id}" availableWhenOff must be a list of "GET /path" or "POST /path" strings.`);
        }
    }
    return { features, actions };
}

export const { features, actions } = buildRegistry(FEATURES);
