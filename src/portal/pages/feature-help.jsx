// The setup and usage pages of a feature. They are built from the feature's `commands`.
// They open when the feature is off, so people can set up Nightbot before they turn it on.
// It also exports helpers for a feature's main page: `featureHelpLinks` and `featureOffBanner`.
import { breadcrumbs, page, rowContext, table } from './layout.jsx';
import { NotFoundError } from '../errors.js';
import { isFeatureEnabled } from '../../features/settings.js';
import { PROVIDER_NAMES } from '../../nightbot.js';

const DASHBOARD_URL = 'https://nightbot.tv/commands/custom';

// Nightbot names for the two userlevels, with the description from the Nightbot documentation.
const EVERYONE = { value: 'everyone', description: 'Normal User', alias: '!botapi' };
const MODERATOR = { value: 'moderator', description: 'Channel Moderator', alias: '!botapi-mod' };

// Lists names with the Oxford comma.
const NAME_LIST = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

const NO_COMMANDS = <p>This feature has no chat commands.</p>;
const WRONG_INPUT = <p>If a command needs input and the input is missing or badly formed, the bot replies with the command's usage line.</p>;

// The Nightbot settings of one command.
function nightbotSettings(name, command) {
    const level = command.modOnly ? MODERATOR : EVERYONE;
    const message = command.query ? `action=${name}&${command.query}` : `action=${name}`;
    const userlevelFlag = command.modOnly ? ` -ul=${level.value}` : '';
    const chatName = `!${name}`;
    return {
        chatName,
        message,
        level,
        chatLine: `!commands add ${chatName} -a=${level.alias}${userlevelFlag} ${message}`,
    };
}

// Returns the feature of the request. Throws NotFoundError when there is none.
function findFeature(c) {
    const features = c.get('features');
    const id = c.req.param('id');
    if (!Object.hasOwn(features, id)) {
        throw new NotFoundError();
    }
    return features[id];
}

// A banner that says the feature is off for this community. Put it directly under the heading.
// The optional note says what the page still lets people do.
export function featureOffBanner(c, feature, note) {
    return (
        <p class="banner">
            {feature.label} is off for this community. An admin or system owner can turn it on from the{' '}
            <a href={`/c/${c.get('community').id}`}>community page</a>.
            {note ? <>{' '}{note}</> : null}
        </p>
    );
}

// The breadcrumb above the heading. The feature links to its main page when it has portal pages.
// The main page opens even when the feature is off.
function helpBreadcrumbs(c, feature, current) {
    const community = c.get('community');
    return breadcrumbs([
        { text: community.name, href: `/c/${community.id}` },
        { text: feature.label, href: feature.portal ? `/c/${community.id}/${feature.id}` : undefined },
        { text: current },
    ]);
}

// The URLs of the Setup and Usage pages of a feature.
export const featureSetupUrl = (communityId, featureId) => `/c/${communityId}/features/${featureId}/setup`;
export const featureUsageUrl = (communityId, featureId) => `/c/${communityId}/features/${featureId}/usage`;

// Links to the Setup and Usage pages of a feature. Show them on the main page of the feature.
export function featureHelpLinks(communityId, feature) {
    return (
        <>
            <a href={featureSetupUrl(communityId, feature.id)}>Set up in Nightbot{rowContext(feature.label)}</a>
            {' · '}<a href={featureUsageUrl(communityId, feature.id)}>Usage in chat{rowContext(feature.label)}</a>
        </>
    );
}

function commandList(feature) {
    return Object.entries(feature.commands ?? {});
}

// GET /c/:community/features/:id/setup
export async function showFeatureSetup(c) {
    const feature = findFeature(c);
    const isOn = await isFeatureEnabled(c.env.DB, c.get('community').id, feature.id);
    const banner = isOn ? null : featureOffBanner(c, feature);
    const crumbs = helpBreadcrumbs(c, feature, 'Set up in Nightbot');
    const title = `Set up ${feature.label} in Nightbot`;
    const commands = commandList(feature).map(([name, command]) => nightbotSettings(name, command));
    if (commands.length === 0) {
        return page(c, title, (
            <>
                {crumbs}
                <h1>{title}</h1>
                {banner}
                {NO_COMMANDS}
            </>
        ));
    }

    const rows = commands.map((command) => (
        <tr>
            <td><code>{command.chatName}</code></td>
            <td><code>{command.message}</code></td>
            <td><code>{command.level.value}</code> ({command.level.description})</td>
            <td><code>{command.level.alias}</code></td>
        </tr>
    ));
    const chatLines = commands.map((command) => <li><code>{command.chatLine}</code></li>);

    return page(c, title, (
        <>
            {crumbs}
            <h1>{title}</h1>
            {banner}
            <p>
                The base commands <code>!botapi</code> (userlevel <code>everyone</code>) and{' '}
                <code>!botapi-mod</code> (userlevel <code>moderator</code>) must already exist in Nightbot.
                A system owner adds them once when the community is created.
            </p>
            <p>
                Add these commands in each Nightbot command list that should use this feature.
            </p>

            <h2>In the Nightbot dashboard</h2>
            <ol>
                <li>Open <a href={DASHBOARD_URL}>Commands, then Custom</a> in the Nightbot dashboard.</li>
                <li>Click the Add Command button.</li>
                <li>Fill in Command, Message, Userlevel, and Alias with the values in the table. Leave Cooldown as it is.</li>
                <li>Save the command. Repeat for each row.</li>
            </ol>
            {table(['Command', 'Message', 'Userlevel', 'Alias'], rows)}
            <p>Alias is the base command to run. Message is the text that Nightbot sends to that base command.</p>

            <h2>In chat</h2>
            <p>You can also add these commands by typing each line in Nightbot chat. Never create the base commands (<code>!botapi</code> and <code>!botapi-mod</code>) in chat. Chat is public, so the command would show the secret.</p>
            <ul class="plain">{chatLines}</ul>
        </>
    ));
}

// GET /c/:community/features/:id/usage
export async function showFeatureUsage(c) {
    const feature = findFeature(c);
    const isOn = await isFeatureEnabled(c.env.DB, c.get('community').id, feature.id);
    const banner = isOn ? null : featureOffBanner(c, feature);
    const title = `${feature.label} usage in chat`;
    const takesInput = commandList(feature).some(([, command]) => command.query);
    const sections = commandList(feature).map(([, command]) => {
        const exampleRows = command.examples.map((example) => (
            <tr>
                <td><code>{example.input}</code></td>
                <td>{example.reply}</td>
            </tr>
        ));
        return (
            <section>
                <h2><code>{command.usage}</code></h2>
                <p>Who can use it: {command.modOnly ? 'moderators only' : 'everyone'}.</p>
                {command.platforms ? <p>Where it works: {NAME_LIST.format(command.platforms.map((id) => PROVIDER_NAMES[id]))} chat only.</p> : null}
                <p>{command.description}</p>
                {exampleRows.length > 0 ? table(['You type', 'The bot replies'], exampleRows) : null}
            </section>
        );
    });
    return page(c, title, (
        <>
            {helpBreadcrumbs(c, feature, 'Usage in chat')}
            <h1>{title}</h1>
            {banner}
            {sections.length > 0
                ? <>{takesInput ? WRONG_INPUT : null}{sections}</>
                : NO_COMMANDS}
        </>
    ));
}
