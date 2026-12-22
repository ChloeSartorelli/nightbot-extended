import { MAX_REPLY_LENGTH } from '../../nightbot.js';
import { getUwuSettings } from './store.js';
import { uwuify } from './uwuify.js';

const NO_TEXT_REPLY = "OwO why didn't u giv me sum text to uwuify??? (つ╥﹏╥)つ *bonks u*";
const TOO_LONG_REPLY = 'Ur message was too long! Twy a showt one, siwwy! (｡•̀ ⤙ •́ ｡ꐦ)';

const tooLong = (text) => Array.from(text).length > MAX_REPLY_LENGTH;

// The same settings, but with no faces, actions, or UwU/OwO, and no repeated punctuation.
function withoutExtras(settings) {
    return { ...settings, faceChance: 0, actionChance: 0, uwuChance: 0, minPunctuation: 1, maxPunctuation: 1 };
}

export const commands = {
    uwu: {
        modOnly: false,
        query: 'text=$(querystring)',
        usage: '!uwu <message>',
        description: 'Turns the message into uwu speech. The reply can end words with a random face or action, so the same message can get a different reply each time.',
        examples: [
            { input: '!uwu hello there, friend!', reply: 'hewwo thewe, fwiend!!! UwU' },
            { input: '!uwu thank you so much', reply: 'thank u so much *huggles*' },
        ],
        async run({ db, community, params }) {
            const text = (params.get('text') ?? '').trim();
            if (text === '') {
                return NO_TEXT_REPLY;
            }
            const settings = await getUwuSettings(db, community.id);
            const reply = uwuify(text, settings);
            if (reply === '') {
                return NO_TEXT_REPLY;
            }
            if (!tooLong(reply)) {
                return reply;
            }
            const plain = uwuify(text, withoutExtras(settings));
            return tooLong(plain) ? TOO_LONG_REPLY : plain;
        },
    },
};
