// Report a listing or a roommate profile to the SubletCampus team.
// Reports go through the report_item function (migration 006); students
// can send one per item and can never read reports back.
(function () {
    'use strict';

    const reasons = {
        listing: [
            ['fake_listing', 'Fake listing', 'The room does not exist or is not really available.'],
            ['wrong_photos', 'Wrong photos', 'The photos show a different place or are copied.'],
            ['scam', 'Scam', 'Asks for money up front, a deposit by card, or personal documents.'],
            ['offensive', 'Offensive', 'Hateful, abusive or inappropriate content.']
        ],
        profile: [
            ['fake_listing', 'Fake profile', 'This does not seem to be a real student.'],
            ['wrong_photos', 'Wrong photo', 'The photo is of someone else or not a person.'],
            ['scam', 'Scam', 'Asks for money, documents or contact outside the site.'],
            ['offensive', 'Offensive', 'Hateful, abusive or inappropriate content.']
        ]
    };

    function node(tag, text, className) {
        const element = document.createElement(tag);
        if (text !== undefined) element.textContent = text;
        if (className) element.className = className;
        return element;
    }

    function friendlyError(error) {
        const known = ['This item is not available to report.', 'You have sent a lot of reports today. Try again tomorrow.', 'Choose a reason for the report.'];
        if (known.includes(error?.message)) return error.message;
        return 'The report could not be sent. Check your connection and try again.';
    }

    // type: 'listing' or 'profile'. id: the listing id or the student's user id.
    function open({ client, type, id, name }) {
        const previousFocus = document.activeElement;
        const dialog = node('dialog', undefined, 'campus-dialog report-dialog');
        const heading = node('h2', type === 'listing' ? 'Report this listing' : 'Report this profile');
        heading.id = 'reportTitle';
        dialog.setAttribute('aria-labelledby', heading.id);
        const intro = node('p', `Tell the SubletCampus team what is wrong with ${name ? '“' + name + '”' : 'this ' + type}. The student is not told who reported them.`);

        const form = node('form', undefined, 'report-form');
        form.noValidate = true;
        const group = node('fieldset', undefined, 'report-reasons');
        group.append(node('legend', 'Reason'));
        for (const [value, label, hint] of reasons[type]) {
            const option = node('label', undefined, 'report-reason');
            const input = node('input');
            input.type = 'radio';
            input.name = 'reason';
            input.value = value;
            const text = node('span');
            text.append(node('strong', label), node('small', hint));
            option.append(input, text);
            group.append(option);
        }
        const detailsLabel = node('label', 'Anything else? (optional)');
        detailsLabel.htmlFor = 'reportDetails';
        const details = node('textarea');
        details.id = 'reportDetails';
        details.maxLength = 500;
        details.rows = 3;
        const status = node('p', '', 'form-status');
        status.setAttribute('role', 'status');
        const actions = node('div', undefined, 'dialog-actions');
        const cancel = node('button', 'Cancel', 'button secondary');
        cancel.type = 'button';
        cancel.addEventListener('click', () => dialog.close());
        const send = node('button', 'Send report', 'button');
        send.type = 'submit';
        actions.append(cancel, send);
        form.append(group, detailsLabel, details, status, actions);

        form.addEventListener('submit', async event => {
            event.preventDefault();
            const reason = form.querySelector('input[name="reason"]:checked')?.value;
            if (!reason) {
                status.textContent = 'Choose a reason first.';
                group.querySelector('input').focus();
                return;
            }
            send.disabled = true;
            status.textContent = 'Sending…';
            const { data, error } = await client.rpc('report_item', {
                p_type: type, p_item: id, p_reason: reason, p_details: details.value.trim()
            });
            if (error) {
                status.textContent = friendlyError(error);
                send.disabled = false;
                return;
            }
            const done = node('p', data === 'already_reported'
                ? 'You have already reported this. The team will look at your first report.'
                : 'Thanks. The team will review it. If someone is asking you for money or documents, stop replying to them.');
            const close = node('button', 'Close', 'button');
            close.type = 'button';
            close.addEventListener('click', () => dialog.close());
            form.replaceWith(done, close);
            close.focus();
        });

        dialog.addEventListener('close', () => {
            dialog.remove();
            if (previousFocus?.isConnected) previousFocus.focus();
        }, { once: true });
        dialog.append(heading, intro, form);
        document.body.append(dialog);
        dialog.showModal();
        group.querySelector('input').focus();
    }

    window.SubletReport = { open, reasons };
})();
