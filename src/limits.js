import { TWITCH_IDS_PER_REQUEST } from './portal/auth/providers.js';

// A run of the Worker on the free plan can make 50 subrequests. A call to fetch() and a D1 query
// each count as one, and a db.batch() counts as one query.
// See https://developers.cloudflare.com/d1/platform/limits/
export const SUBREQUEST_LIMIT = 50;

// One run checks at most this many community channels. See "If a capacity banner shows" in docs/03_maintenance.md.
export const MAX_CHANNELS_PER_RUN = TWITCH_IDS_PER_REQUEST;

// The banner and the log warning start at this number of channels. It is 10 below MAX_CHANNELS_PER_RUN,
// to give owners time to act before channels are left out.
export const CHANNELS_WARNING_AT = MAX_CHANNELS_PER_RUN - 10;

// Returns how close `count` is to `limit`. `count` is the total number of items, such as all
// communities with a Twitch channel. Returns one of:
//   'reached'  count > limit. The run takes at most `limit` items. Some items are left out.
//   'near'     count >= warningAt, up to and including `limit`. No item is left out yet.
//   null       there is room.
export function capacityLevel(count, { warningAt, limit }) {
    if (count > limit) {
        return 'reached';
    }
    return count >= warningAt ? 'near' : null;
}
