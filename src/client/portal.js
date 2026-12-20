// The browser script of the portal. The layout loads it on every page. The htmx settings are
// in the <meta name="htmx-config"> tag of the layout, so that they apply before htmx starts.
import 'htmx.org';
import './confirm-dialog.js';
import './focus.js';
import './inline-edit.js';
import './make-key.js';
import './partial-swap.js';
import './tooltip.js';
