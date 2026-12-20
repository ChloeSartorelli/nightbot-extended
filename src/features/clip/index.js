import { commands } from './commands.js';
import { portal } from './portal.jsx';

export const CLIP_FEATURE_ID = 'clip';

export default {
    id: CLIP_FEATURE_ID,
    label: 'Clips',
    commands,
    portal,
};
