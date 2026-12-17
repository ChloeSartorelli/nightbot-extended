// Shows a secret once, with the Nightbot base command to paste.
export function secretNotice(c, title, secret) {
    const command = `$(urlfetch https://${c.env.BOT_HOST}/${secret}/run?$(query))`;
    return (
        <div class="notice">
            <h2>{title}</h2>
            <p>Copy these now. They cannot be shown again. Only a hash of the secret is stored.</p>
            <p>Secret:</p>
            <pre>{secret}</pre>
            <p>Nightbot base command response. Use it for both <code>!botapi</code> and <code>!botapi-mod</code>, in the Nightbot dashboard only:</p>
            <pre>{command}</pre>
        </div>
    );
}
