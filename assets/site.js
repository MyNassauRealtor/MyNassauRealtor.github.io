/*! MyNassauRealtor.com — client bundle. Source: src/client/*.js */
(function () {
"use strict";
/**
 * analytics.js — the measurement layer (BOOTSTRAP §12).
 *
 * Everything is pushed to window.dataLayer. GTM decides what to do with it,
 * which means adding GA4, Google Ads or any other destination is a GTM change
 * and never a code deploy.
 *
 * HARD RULE: no personally identifiable information ever enters dataLayer.
 * No name, no email, no phone number, no property address, no message text.
 * `pushEvent` strips anything that looks like PII as a last line of defence —
 * see stripPii() below. If you find yourself wanting to send a value that a
 * person typed, the answer is no.
 *
 * Events emitted here are documented in docs/ANALYTICS_MEASUREMENT_PLAN.md.
 * Changing an event name here without updating that document breaks reporting.
 */

const PII_KEYS = /(^|_)(name|email|phone|tel|address|message|first|last|zip|postal)($|_)/i;
const EMAIL_LIKE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const PHONE_LIKE = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/;

/** Push an event, with a PII guard in front of it. */
function pushEvent(event, params = {}) {
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ event, ...stripPii(params) });
}

function stripPii(params) {
  const safe = {};
  for (const [key, value] of Object.entries(params)) {
    if (PII_KEYS.test(key)) continue;
    if (typeof value === 'string' && (EMAIL_LIKE.test(value) || PHONE_LIKE.test(value))) continue;
    safe[key] = value;
  }
  return safe;
}

/* ---------------------------------------------------------------------------
   Page context — pushed once, so every downstream tag can segment by it.
   --------------------------------------------------------------------------- */
function initPageContext() {
  const params = new URLSearchParams(window.location.search);
  const utm = {};
  for (const key of ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'msclkid']) {
    const value = params.get(key);
    if (value) utm[key] = value.slice(0, 200);
  }

  // First-touch attribution survives the session so a conversion three pages
  // later still knows which ad or referral started it.
  try {
    const stored = sessionStorage.getItem('mnr_attribution');
    if (Object.keys(utm).length > 0) {
      sessionStorage.setItem('mnr_attribution', JSON.stringify(utm));
    } else if (stored) {
      Object.assign(utm, JSON.parse(stored));
    }
  } catch {
    // Private browsing can throw on sessionStorage. Attribution is a nice to
    // have; never let it break the page.
  }

  pushEvent('page_context', {
    page_path: window.location.pathname,
    page_type: document.body.dataset.pageType || 'page',
    ...utm,
  });
}

/** Read stored first-touch attribution. Used by the form to tag a submission. */
function getAttribution() {
  try {
    return JSON.parse(sessionStorage.getItem('mnr_attribution') || '{}');
  } catch {
    return {};
  }
}

/* ---------------------------------------------------------------------------
   Scroll depth — 25/50/75/90%. Each threshold fires at most once per page.
   --------------------------------------------------------------------------- */
function initScrollDepth(thresholds = [25, 50, 75, 90]) {
  const fired = new Set();
  let ticking = false;

  function check() {
    ticking = false;
    const scrollable = document.documentElement.scrollHeight - window.innerHeight;
    if (scrollable <= 0) return;

    const percent = Math.round((window.scrollY / scrollable) * 100);
    for (const threshold of thresholds) {
      if (percent >= threshold && !fired.has(threshold)) {
        fired.add(threshold);
        pushEvent('scroll_depth', { percent_scrolled: threshold, page_path: window.location.pathname });
      }
    }
    if (fired.size === thresholds.length) {
      window.removeEventListener('scroll', onScroll);
    }
  }

  function onScroll() {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(check);
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  check();
}

/* ---------------------------------------------------------------------------
   Engaged reading — the signal that separates a reader from a bounce.
   Fires once when someone has been on an article for `seconds` of ACTIVE time
   (tab visible) and has scrolled past halfway. Time alone is not engagement;
   an abandoned tab would qualify.
   --------------------------------------------------------------------------- */
function initEngagedReading({ seconds = 45, minScroll = 50 } = {}) {
  const article = document.querySelector('[data-insight]');
  let activeSeconds = 0;
  let deepEnough = false;
  let fired = false;

  const timer = setInterval(() => {
    if (document.visibilityState === 'visible') activeSeconds += 1;
    maybeFire();
  }, 1000);

  function onScroll() {
    const scrollable = document.documentElement.scrollHeight - window.innerHeight;
    if (scrollable <= 0) {
      deepEnough = true;
    } else if ((window.scrollY / scrollable) * 100 >= minScroll) {
      deepEnough = true;
    }
    maybeFire();
  }

  function maybeFire() {
    if (fired || activeSeconds < seconds || !deepEnough) return;
    fired = true;
    clearInterval(timer);
    window.removeEventListener('scroll', onScroll);
    pushEvent('engaged_reading', {
      page_path: window.location.pathname,
      content_id: article ? article.dataset.insight : null,
      active_seconds: activeSeconds,
    });
  }

  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
}

/* ---------------------------------------------------------------------------
   Click tracking — declarative. Any element with data-track fires that event.
   Outbound links and property-search links are handled without extra markup.
   --------------------------------------------------------------------------- */
function initClickTracking() {
  document.addEventListener(
    'click',
    (event) => {
      const el = event.target.closest('[data-track], a[data-outbound], a[href^="tel:"], a[href^="mailto:"]');
      if (!el) return;

      const href = el.getAttribute('href') || '';
      const base = {
        page_path: window.location.pathname,
        link_text: (el.textContent || '').trim().slice(0, 100),
        link_location: el.dataset.trackLocation || 'unspecified',
      };

      if (el.dataset.track) {
        pushEvent(el.dataset.track, {
          ...base,
          link_url: href,
          ...(el.dataset.track === 'property_search_click' ? { search_provider: 'cbamhomes' } : {}),
        });
        return;
      }

      if (href.startsWith('tel:')) {
        pushEvent('phone_click', base);
      } else if (href.startsWith('mailto:')) {
        pushEvent('email_click', base);
      } else if (el.dataset.outbound) {
        pushEvent('outbound_click', { ...base, link_domain: safeHost(href), link_url: href });
      }
    },
    { capture: true },
  );
}

function safeHost(href) {
  try {
    return new URL(href, window.location.origin).hostname;
  } catch {
    return 'unknown';
  }
}
/**
 * nav.js — mobile navigation disclosure.
 *
 * The panel is a plain <nav hidden>. On desktop CSS forces it visible and
 * hides the toggle, so this script is a no-op there. Progressive enhancement:
 * with JS disabled the panel stays hidden, and every nav destination is still
 * reachable from the footer.
 */

function initNav() {
  const toggle = document.querySelector('[data-nav-toggle]');
  const panel = document.querySelector('[data-nav-panel]');
  if (!toggle || !panel) return;

  const label = toggle.querySelector('[data-nav-toggle-label]');
  const desktop = window.matchMedia('(min-width: 62rem)');

  function setOpen(open) {
    toggle.setAttribute('aria-expanded', String(open));
    panel.hidden = !open;
    if (label) label.textContent = open ? 'Close' : 'Menu';
  }

  toggle.addEventListener('click', () => {
    setOpen(toggle.getAttribute('aria-expanded') !== 'true');
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
      setOpen(false);
      toggle.focus();
    }
  });

  // Clicking outside closes it, but only while it is actually a panel.
  document.addEventListener('click', (event) => {
    if (desktop.matches) return;
    if (toggle.getAttribute('aria-expanded') !== 'true') return;
    if (panel.contains(event.target) || toggle.contains(event.target)) return;
    setOpen(false);
  });

  // Returning to desktop width must not leave a stale open state behind.
  desktop.addEventListener('change', () => setOpen(false));

  setOpen(false);
}
/**
 * contact-form.js — client-side behaviour for the contact form.
 *
 * Progressive enhancement: without JavaScript the form is a normal POST and
 * the server redirects to /thank-you/. This script upgrades it to an in-place
 * submission with inline validation and analytics events. It never becomes
 * required for the form to work.
 *
 * Validation here is a courtesy to the visitor. The server re-validates
 * everything — see src/server/validate.js. Nothing typed here is trusted.
 */

/**
 * Substituted at build time from src/data/site.json (agent.mobile).
 * Never hardcode a phone number or email address in this file — these are
 * facts about a real person and site.json is their only source of truth.
 * Renders as an empty string when no number is confirmed, so the sentence
 * still reads correctly without one.
 */
const FALLBACK_CONTACT = ', or call or text Richard at (516) 924-3116';

function initContactForm() {
  const form = document.querySelector('[data-contact-form]');
  if (!form) return;

  const status = form.querySelector('[data-form-status]');
  const submitButton = form.querySelector('[data-form-submit]');
  const startedAt = form.querySelector('[data-form-started]');
  const referrer = form.querySelector('[data-form-referrer]');
  const utmField = form.querySelector('[data-form-utm]');

  // Timestamp the render, not the first keystroke: the server uses the elapsed
  // time as a bot signal (a form completed in under a few seconds was not read).
  if (startedAt) startedAt.value = String(Date.now());
  if (referrer) referrer.value = document.referrer ? document.referrer.slice(0, 500) : '';
  if (utmField) utmField.value = JSON.stringify(getAttribution());

  // Pre-select the topic when a page deep-links with ?topic=...
  const requestedTopic = new URLSearchParams(window.location.search).get('topic');
  const topicSelect = form.querySelector('#topic');
  if (requestedTopic && topicSelect) {
    const match = [...topicSelect.options].find((o) => o.value === requestedTopic);
    if (match) topicSelect.value = requestedTopic;
  }

  // contact_start fires once, on first real interaction — the top of the
  // conversion funnel described in docs/ANALYTICS_MEASUREMENT_PLAN.md.
  let started = false;
  form.addEventListener(
    'input',
    () => {
      if (started) return;
      started = true;
      pushEvent('contact_start', {
        page_path: window.location.pathname,
        form_id: 'contact',
        topic: topicSelect ? topicSelect.value : 'general',
      });
    },
    { once: false },
  );

  form.addEventListener('submit', async (event) => {
    const errors = validate(form);
    showErrors(form, errors);

    if (errors.length > 0) {
      event.preventDefault();
      pushEvent('contact_error', {
        page_path: window.location.pathname,
        form_id: 'contact',
        error_fields: errors.map((e) => e.field).join(','),
        error_type: 'client_validation',
      });
      const firstField = form.querySelector(`[name="${errors[0].field}"]`);
      if (firstField) firstField.focus();
      setStatus(status, 'error', 'Please fix the highlighted fields and try again.');
      return;
    }

    // Everything past this point is the enhanced path. If fetch is missing,
    // fall through to the browser's native submit.
    if (typeof window.fetch !== 'function') return;

    event.preventDefault();
    setBusy(submitButton, true);
    setStatus(status, 'pending', 'Sending…');

    try {
      const response = await fetch(form.action, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new FormData(form),
      });

      const payload = await response.json().catch(() => ({}));

      if (!response.ok || payload.ok !== true) {
        throw new Error(payload.error || `Request failed (${response.status})`);
      }

      // Success. No PII in the event — only that a submission occurred.
      pushEvent('contact_submit', {
        page_path: window.location.pathname,
        form_id: 'contact',
        topic: form.topic ? form.topic.value : 'general',
        timeframe: form.timeframe ? form.timeframe.value : 'unsure',
        lead_id: payload.referenceId || null,
      });

      showSuccess(form, payload.referenceId);
    } catch (error) {
      setBusy(submitButton, false);
      setStatus(status, 'error', `That did not go through. Please try again${FALLBACK_CONTACT}.`);
      pushEvent('contact_error', {
        page_path: window.location.pathname,
        form_id: 'contact',
        error_type: 'network_or_server',
      });
    }
  });
}

/* --- Validation ----------------------------------------------------------- */

function validate(form) {
  const errors = [];
  const value = (name) => (form.elements[name] ? String(form.elements[name].value || '').trim() : '');

  if (value('name').length < 2) {
    errors.push({ field: 'name', message: 'Please enter your name.' });
  }

  const email = value('email');
  const phone = value('phone');

  if (!email && !phone) {
    errors.push({ field: 'email', message: 'Give Richard one way to reach you — an email address or a phone number.' });
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) {
    errors.push({ field: 'email', message: 'That email address does not look right.' });
  }
  if (phone && phone.replace(/\D/g, '').length < 10) {
    errors.push({ field: 'phone', message: 'A US phone number needs 10 digits.' });
  }
  if (value('message').length < 10) {
    errors.push({ field: 'message', message: 'Tell Richard a little about what is going on — a sentence is enough.' });
  }
  if (form.elements.consent && !form.elements.consent.checked) {
    errors.push({ field: 'consent', message: 'Please confirm you are asking Richard to reply.' });
  }

  return errors;
}

function showErrors(form, errors) {
  form.querySelectorAll('[data-error-for]').forEach((el) => {
    el.textContent = '';
    const field = form.elements[el.dataset.errorFor];
    if (field) field.removeAttribute('aria-invalid');
  });

  for (const error of errors) {
    const holder = form.querySelector(`[data-error-for="${error.field}"]`);
    const field = form.elements[error.field];
    if (holder) holder.textContent = error.message;
    if (field) {
      field.setAttribute('aria-invalid', 'true');
      if (holder && holder.id) field.setAttribute('aria-describedby', holder.id);
    }
  }
}

/* --- UI state ------------------------------------------------------------- */

function setStatus(node, kind, message) {
  if (!node) return;
  node.className = `form__status form__status--${kind}`;
  node.textContent = message;
}

function setBusy(button, busy) {
  if (!button) return;
  button.disabled = busy;
  button.textContent = busy ? 'Sending…' : 'Send it to Richard';
}

function showSuccess(form, referenceId) {
  const panel = document.createElement('div');
  panel.className = 'form__status form__status--success';
  panel.setAttribute('role', 'status');
  panel.tabIndex = -1;
  panel.innerHTML =
    '<p><strong>Sent. Richard will read this himself.</strong></p>' +
    `<p>Expect a reply within one business day${FALLBACK_CONTACT ? `. If it is urgent${FALLBACK_CONTACT}` : ''}.</p>` +
    (referenceId ? `<p style="font-size:0.85em;opacity:0.8">Reference: ${escapeText(referenceId)}</p>` : '');

  form.replaceWith(panel);
  panel.focus();
}

function escapeText(value) {
  const node = document.createElement('span');
  node.textContent = String(value);
  return node.innerHTML;
}
/**
 * main.js — the single client entry point.
 *
 * Bundled to /assets/site.js by scripts/build.js. Everything is optional
 * enhancement: if this file fails to load, the site still reads, navigates
 * (via the footer) and submits its form.
 */



function boot() {
  initNav();
  initClickTracking();
  initPageContext();
  initScrollDepth();
  initContactForm();

  // Engaged-reading only makes sense on long-form content.
  if (document.querySelector('[data-insight]')) {
    initEngagedReading();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
})();