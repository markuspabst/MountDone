// Small client-side behaviors on top of server-rendered pages:
// keyboard shortcuts, command menu, live timer clocks, week drag and drop.
(() => {
  'use strict';

  const CLOCK_TICK_MS = 1000;
  const PALETTE_MAX_RESULTS = 12;
  const PAGES = [
    { label: 'New task', hint: 'N', url: () => newTaskUrl() },
    { label: 'Go to Today', hint: 'page', url: () => '/' },
    { label: 'Go to Week planner', hint: 'page', url: () => '/week' },
    { label: 'Go to Focus', hint: 'F', url: () => '/focus' },
    { label: 'Go to Goals', hint: 'page', url: () => '/goals' },
    { label: 'New goal', hint: 'action', url: () => '/goals#new-goal' },
    { label: 'Go to Weekly review', hint: 'page', url: () => '/review' },
    { label: 'Go to Settings', hint: 'page', url: () => '/settings' },
  ];

  function newTaskUrl() {
    const next = encodeURIComponent(location.pathname + location.search);
    return `/tasks/new?next=${next}`;
  }

  function go(url) {
    htmx.ajax('GET', url, { target: 'body', swap: 'innerHTML' }).then(() =>
      history.pushState({}, '', url),
    );
  }

  function isTyping(target) {
    return (
      target instanceof HTMLElement &&
      (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
    );
  }

  // --- Live clocks: <span data-started="ISO"> shows elapsed hh:mm:ss -------------------------

  function formatClock(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    return [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60]
      .map((n) => String(n).padStart(2, '0'))
      .join(':');
  }

  function tickClocks() {
    for (const el of document.querySelectorAll('[data-started]')) {
      el.textContent = formatClock(Date.now() - Date.parse(el.dataset.started));
    }
  }

  setInterval(tickClocks, CLOCK_TICK_MS);

  // --- Command menu -------------------------------------------------------------------------

  async function paletteResults(query) {
    const needle = query.trim().toLowerCase();
    const pages = PAGES.filter((p) => p.label.toLowerCase().includes(needle)).map((p) => ({
      label: p.label,
      hint: p.hint,
      url: p.url(),
    }));
    if (needle === '') {
      return pages;
    }
    const response = await fetch(`/search?q=${encodeURIComponent(needle)}`);
    const found = response.ok ? await response.json() : [];
    return [...pages, ...found].slice(0, PALETTE_MAX_RESULTS);
  }

  function openPalette() {
    const dialog = document.getElementById('palette');
    if (!dialog || dialog.open) {
      return;
    }
    const input = dialog.querySelector('input');
    const list = dialog.querySelector('ul');
    let results = [];
    let selected = 0;

    function draw() {
      list.replaceChildren(
        ...results.map((r, i) => {
          const li = document.createElement('li');
          li.className = i === selected ? 'selected' : '';
          li.setAttribute('role', 'option');
          const label = document.createElement('span');
          label.textContent = r.label;
          const hint = document.createElement('span');
          hint.className = 'muted small';
          hint.textContent = r.hint;
          li.append(label, hint);
          li.addEventListener('click', () => choose(i));
          return li;
        }),
      );
    }

    function choose(i) {
      const result = results[i];
      if (result) {
        dialog.close();
        go(result.url);
      }
    }

    // Only the latest query may update the list; Enter waits for it to finish.
    let latest = 0;
    let pending = Promise.resolve();
    function refresh() {
      const query = ++latest;
      pending = paletteResults(input.value).then((found) => {
        if (query === latest) {
          results = found;
          selected = 0;
          draw();
        }
      });
      return pending;
    }

    input.value = '';
    input.oninput = refresh;
    input.onkeydown = (event) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        selected = (selected + step + results.length) % Math.max(results.length, 1);
        draw();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        pending.then(() => choose(selected));
      }
    };
    dialog.showModal();
    refresh();
  }

  // --- Keyboard shortcuts -------------------------------------------------------------------

  // Keep in sync with the menu badges and help dialog in base.html.
  const PAGE_SHORTCUTS = new Map([
    ['t', '/'],
    ['w', '/week'],
    ['f', '/focus'],
    ['g', '/goals'],
    ['r', '/review'],
    ['s', '/settings'],
  ]);

  document.addEventListener('keydown', (event) => {
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      openPalette();
      return;
    }
    if (mod && event.key === 'Enter') {
      const complete = document.getElementById('complete-form');
      if (complete) {
        event.preventDefault();
        complete.requestSubmit();
      }
      return;
    }
    if (mod || event.altKey || isTyping(event.target) || document.querySelector('dialog[open]')) {
      return;
    }
    if (event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      go(newTaskUrl());
    } else if (PAGE_SHORTCUTS.has(event.key.toLowerCase())) {
      event.preventDefault();
      go(PAGE_SHORTCUTS.get(event.key.toLowerCase()));
    } else if (event.key === '?') {
      document.getElementById('help')?.showModal();
    } else if (event.key === ' ' && document.getElementById('timer-form')) {
      // A focused button or link handles Space itself; submitting too would toggle twice.
      if (event.target instanceof HTMLButtonElement || event.target instanceof HTMLAnchorElement) {
        return;
      }
      event.preventDefault();
      document.getElementById('timer-form').requestSubmit();
    }
  });

  // --- Account menu: a <details> popup that closes on outside click or Esc ---------------------

  function closeAccountMenu() {
    document.querySelector('.account-menu[open]')?.removeAttribute('open');
  }

  document.addEventListener('click', (event) => {
    if (!event.target.closest('.account-menu')) {
      closeAccountMenu();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeAccountMenu();
    }
  });

  // --- Per-page setup (runs on load and after every htmx swap) -------------------------------

  function setupTimezone(root) {
    for (const input of root.querySelectorAll('input[name="timezone"]')) {
      input.value = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    }
  }

  function setupWeek(root) {
    for (const list of root.querySelectorAll('[data-column]')) {
      Sortable.create(list, {
        group: 'week',
        draggable: '[data-task]',
        animation: 150,
        onEnd: async (event) => {
          const before = event.item.nextElementSibling?.dataset.task ?? '';
          const body = new URLSearchParams({
            scheduled_date: event.to.dataset.column === 'backlog' ? '' : event.to.dataset.column,
            before,
          });
          const response = await fetch(`/tasks/${event.item.dataset.task}/move`, {
            method: 'POST',
            body,
          });
          if (!response.ok) {
            alert((await response.json()).error ?? 'Could not move the task');
          }
          // Refresh counts and ordering from the server.
          htmx.ajax('GET', location.pathname + location.search, { target: 'body' });
        },
      });
    }
  }

  // Day view on Today: drop a task (list row or block) on a half-hour slot to set its time.
  function setupDayView(root) {
    for (const task of root.querySelectorAll('[data-drag-task]')) {
      task.addEventListener('dragstart', (event) => {
        event.dataTransfer.setData('text/plain', task.dataset.dragTask);
        event.dataTransfer.effectAllowed = 'move';
      });
    }
    for (const grid of root.querySelectorAll('.dayview-grid')) {
      for (const slot of grid.querySelectorAll('.dayview-slot')) {
        slot.addEventListener('dragover', (event) => {
          event.preventDefault();
          slot.classList.add('drop-target');
        });
        slot.addEventListener('dragleave', () => slot.classList.remove('drop-target'));
        slot.addEventListener('drop', async (event) => {
          event.preventDefault();
          slot.classList.remove('drop-target');
          const taskId = event.dataTransfer.getData('text/plain');
          if (!/^\d+$/.test(taskId)) {
            return;
          }
          const body = new URLSearchParams({
            scheduled_date: grid.dataset.day,
            scheduled_time: slot.dataset.time,
          });
          const response = await fetch(`/tasks/${taskId}/schedule`, { method: 'POST', body });
          if (!response.ok) {
            alert((await response.json()).error ?? 'Could not schedule the task');
          }
          htmx.ajax('GET', location.pathname + location.search, { target: 'body' });
        });
      }
    }
  }

  htmx.onLoad((root) => {
    tickClocks();
    setupTimezone(root);
    setupWeek(root);
    setupDayView(root);
  });
})();
