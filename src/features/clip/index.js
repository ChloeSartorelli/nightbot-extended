import { commands } from './commands.js';
import { portal } from './portal.jsx';

export const CLIP_FEATURE_ID = 'clip';

export default {
    id: CLIP_FEATURE_ID,
    label: 'Clips',
    commands,
    portal,
    // The Clips page opens while Clips is off for a community. Remove still works, so that a community can remove its Twitch account.
    availableWhenOff: ['POST /remove'],
};
