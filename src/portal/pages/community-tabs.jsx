import { FLASH_REGION_ID, page } from './layout.jsx';
import { can } from '../permissions.js';

// The frame of a community page: the heading, the tab bar, and the content of one tab.
// The tabs are links to separate pages. With JavaScript, a click swaps only the region below the heading.
// The flash region above the heading is swapped with it. See src/client/focus.js for the focus.
// Without JavaScript, the links load the page.

export const REGION_ID = 'community-region';

const TABS = [
    { id: 'features', label: 'Features', path: '', permission: null },
    { id: 'people', label: 'People', path: '/people', permission: 'viewPeople' },
    { id: 'secret', label: 'Secret', path: '/secret', permission: 'rotateSecret' },
    { id: 'channel', label: 'Twitch channel', path: '/channel', permission: 'setTwitchChannel' },
];

function visibleTabs(c, community) {
    return TABS.filter((tab) => (
        tab.permission === null || can(c.get('access'), tab.permission, { communityId: community.id })
    ));
}

function tabBar(community, tabs, currentId) {
    const links = tabs.map((tab) => (
        <li>
            <a
                href={`/c/${community.id}${tab.path}`}
                aria-current={tab.id === currentId ? 'page' : undefined}
                hx-target={`#${REGION_ID}`}
                hx-select={`#${REGION_ID}`}
                hx-select-oob={`#${FLASH_REGION_ID}:innerHTML`}
                hx-swap="outerHTML"
                hx-push-url="true"
            >
                {tab.label}
            </a>
        </li>
    ));
    return <nav class="tabs" aria-label="Community sections"><ul class="plain">{links}</ul></nav>;
}

// Renders a community page. `tabId` is "features", "people", "secret", or "channel".
// `content` is the content of the tab. It comes after the <h2> that names the tab.
// The tab bar shows only when the user can see more than one tab. The <h2> is visually hidden when the tab bar shows.
export function communityPage(c, tabId, content, status = 200) {
    const community = c.get('community');
    const tabs = visibleTabs(c, community);
    const showBar = tabs.length > 1;
    const current = TABS.find((tab) => tab.id === tabId);
    const title = tabId === 'features' ? community.name : `${current.label} - ${community.name}`;
    return page(c, title, (
        <>
            <h1>{community.name}</h1>
            <div id={REGION_ID} data-community-region>
                {showBar ? tabBar(community, tabs, tabId) : null}
                <h2 class={showBar ? 'visually-hidden' : undefined}>{current.label}</h2>
                {content}
            </div>
        </>
    ), status);
}
