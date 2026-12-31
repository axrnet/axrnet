import { clampPercentage, escapeHTML, safeCsvCell } from './safe-values.mjs';

const iconPaths = {
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/>',
  projects: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M9 4v5"/>',
  tasks: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="m3 6 1.2 1.2L6.5 5M3 12l1.2 1.2L6.5 11M3 18l1.2 1.2L6.5 17"/>',
  analytics: '<path d="M4 19V5M4 19h17"/><path d="m7 15 4-4 3 2 6-7"/><path d="M16 6h4v4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8.2 8.2 0 0 1-1.6.9l-.3 1.8h-2.8l-.3-1.8a8.2 8.2 0 0 1-1.6-.9l-1.7.7-1.4-2.4 1.4-1.1a7.8 7.8 0 0 1 0-1.9l-1.4-1.1 1.4-2.4 1.7.7a8.2 8.2 0 0 1 1.6-.9l.3-1.8h2.8l.3 1.8a8.2 8.2 0 0 1 1.6.9l1.7-.7 1.4 2.4-1.4 1.1a7.8 7.8 0 0 1 0 1.9Z"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.6 9a2.5 2.5 0 1 1 4.5 1.5c-.9 1-2.1 1.3-2.1 2.8M12 17h.01"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.5 4.5"/>',
  bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>',
  moon: '<path d="M20.8 14.2A8.8 8.8 0 0 1 9.8 3.2 8.9 8.9 0 1 0 20.8 14.2Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 20h16"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/>',
  trend: '<path d="m3 17 6-6 4 4 8-9M15 6h6v6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM20 8v6m3-3h-6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8m-8 4h8"/>',
  sparkle: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3ZM19 16l1 2.5 2.5 1-2.5 1L19 23l-1-2.5-2.5-1 2.5-1L19 16Z"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  filter: '<path d="M4 5h16M7 12h10m-7 7h4"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5ZM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  shield: '<path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m9 12 2 2 4-4"/>',
};

const icon = (name, className = '') => `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${iconPaths[name] || iconPaths.sparkle}</svg>`;

const state = {
  activeView: 'dashboard',
  tasks: [],
  projects: [],
  overview: null,
  search: '',
  dashboardFilter: 'all',
  taskFilter: 'all',
  range: '7d',
  theme: 'light',
  notificationsRead: false,
  loading: true,
};

const $ = (selector, scope = document) => scope.querySelector(selector);
const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];
const shell = $('#app-shell');
const viewPanel = $('#view-panel');
const taskModal = $('#task-modal');
const navItems = $$('.nav-item[data-view]');

function safelyReadPreference(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
function safelyWritePreference(key, value) {
  try { localStorage.setItem(key, value); } catch { /* Private browsing or disabled storage: keep the UI usable. */ }
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) },
  });
  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await response.json() : await response.text();
  if (!response.ok) throw new Error(payload?.error?.message || `Request failed (${response.status})`);
  return payload;
}

async function loadWorkspace() {
  state.loading = true;
  viewPanel.setAttribute('aria-busy', 'true');
  try {
    const [overview, tasks, projects] = await Promise.all([
      api('/api/overview'), api('/api/tasks'), api('/api/projects'),
    ]);
    state.overview = overview;
    state.tasks = tasks;
    state.projects = projects;
    state.loading = false;
    render();
  } catch (error) {
    state.loading = false;
    viewPanel.innerHTML = `<div class="error-state">${icon('shield')}<strong>Could not load the workspace</strong><span>${escapeHTML(error.message)}</span><button class="button button--secondary" type="button" data-action="retry">Try again</button></div>`;
    viewPanel.setAttribute('aria-busy', 'false');
  }
}

function setTheme(theme) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = state.theme;
  safelyWritePreference('axrnet-theme', state.theme);
  const button = $('#theme-button');
  button.innerHTML = icon(state.theme === 'dark' ? 'sun' : 'moon');
  button.setAttribute('aria-label', state.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode');
  button.title = state.theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  if (state.activeView === 'settings') render();
}

function setActiveView(view) {
  state.activeView = view;
  closePopovers();
  navItems.forEach((item) => {
    const active = item.dataset.view === view;
    item.classList.toggle('is-active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  const labels = { dashboard: 'Dashboard', projects: 'Projects', tasks: 'My tasks', analytics: 'Analytics', settings: 'Settings' };
  $('#breadcrumb-current').textContent = labels[view] || 'Dashboard';
  const heading = {
    dashboard: ['Welcome back, Alex', 'Here’s what’s happening with your projects today.'],
    projects: ['Your projects', 'Keep every initiative moving in the right direction.'],
    tasks: ['Your tasks', 'A clear view of what needs your attention next.'],
    analytics: ['Project analytics', 'Track progress, activity and the health of your workspace.'],
    settings: ['Workspace settings', 'Make AXRNET Studio work the way you do.'],
  }[view];
  $('#page-title').innerHTML = `${escapeHTML(heading[0])}${view === 'dashboard' ? ' <span class="wave" aria-hidden="true">✦</span>' : ''}`;
  $('#page-description').textContent = heading[1];
  $('#current-date').textContent = view === 'dashboard' ? 'YOUR WORKSPACE · TODAY' : `WORKSPACE · ${labels[view].toUpperCase()}`;
  const showNewTask = view !== 'settings';
  $('[data-action="new-task"]')?.toggleAttribute('hidden', !showNewTask);
  render();
  closeMobileSidebar();
}

function render() {
  if (state.loading) return;
  const renderers = {
    dashboard: renderDashboard,
    projects: renderProjects,
    tasks: renderTasks,
    analytics: renderAnalytics,
    settings: renderSettings,
  };
  viewPanel.innerHTML = (renderers[state.activeView] || renderDashboard)();
  viewPanel.setAttribute('aria-busy', 'false');
  const openTasks = state.tasks.filter((task) => task.status !== 'done').length;
  $('#open-task-count').textContent = String(openTasks);
}

function renderStatCard({ label, value, change, note, iconName, tone = '' }) {
  return `<article class="stat-card" style="--stat-glow: ${tone === 'green' ? 'rgba(35, 174, 129, .09)' : tone === 'blue' ? 'rgba(82, 146, 244, .09)' : tone === 'amber' ? 'rgba(213, 156, 62, .09)' : 'rgba(124, 92, 236, .08)'}">
    <div class="stat-top"><span class="stat-label">${escapeHTML(label)}</span><span class="stat-icon ${tone ? `stat-icon--${tone}` : ''}">${icon(iconName)}</span></div>
    <div class="stat-value"><strong>${escapeHTML(value)}</strong><span class="stat-change">${escapeHTML(change)}</span></div>
    <div class="stat-note">${escapeHTML(note)}</div>
  </article>`;
}

function chartMarkup(values = [22, 30, 27, 44, 41, 55, 48, 63, 58, 70, 66, 83], large = false) {
  const width = 620;
  const height = large ? 235 : 145;
  const top = 12;
  const bottom = height - 15;
  const max = Math.max(...values, 100);
  const min = 0;
  const points = values.map((value, index) => {
    const x = 8 + (index / Math.max(values.length - 1, 1)) * (width - 16);
    const y = bottom - ((value - min) / (max - min)) * (bottom - top);
    return [x, y];
  });
  const line = points.map(([x, y], index) => `${index ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${points.at(-1)[0].toFixed(1)},${bottom} L${points[0][0].toFixed(1)},${bottom} Z`;
  const last = points.at(-1);
  return `<div class="chart-wrap"><svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="Project completion trend chart">
    <defs><linearGradient id="chart-fill" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="#8e6bf0" stop-opacity=".28"/><stop offset="100%" stop-color="#8e6bf0" stop-opacity=".015"/></linearGradient><linearGradient id="chart-stroke" x1="0" x2="1" y1="0" y2="0"><stop offset="0%" stop-color="#a36aee"/><stop offset="100%" stop-color="#5d9ff2"/></linearGradient></defs>
    <path class="chart-grid-line" d="M0 ${height * .25}H${width} M0 ${height * .5}H${width} M0 ${height * .75}H${width}"/><path class="chart-area" d="${area}"/><path class="chart-line" d="${line}"/><circle class="chart-point" cx="${last[0]}" cy="${last[1]}" r="4.6"/>
  </svg></div>`;
}

function statusText(status) {
  return ({ done: 'Completed', 'in-progress': 'In progress', todo: 'To do', review: 'In review' })[status] || 'To do';
}
function statusClass(status) {
  return ({ done: 'done', 'in-progress': 'progress', todo: 'todo', review: 'review' })[status] || 'todo';
}
function taskRow(task) {
  const complete = task.status === 'done';
  return `<tr>
    <td><div class="task-name-cell"><button class="task-check ${complete ? 'is-checked' : ''}" type="button" data-task-toggle="${escapeHTML(task.id)}" aria-label="${complete ? 'Mark as incomplete' : 'Mark as complete'}: ${escapeHTML(task.title)}" aria-pressed="${complete}">${complete ? icon('check') : ''}</button><span class="task-name ${complete ? 'is-complete' : ''}">${escapeHTML(task.title)}</span></div></td>
    <td class="task-project">${escapeHTML(task.project)}</td>
    <td><span class="status-pill status-pill--${statusClass(task.status)}">${statusText(task.status)}</span></td>
    <td><span class="priority-pill priority-pill--${escapeHTML(task.priority)}">${escapeHTML(task.priority[0].toUpperCase() + task.priority.slice(1))}</span></td>
  </tr>`;
}

function getFilteredTasks(filter = 'all') {
  const query = state.search.trim().toLowerCase();
  return state.tasks.filter((task) => {
    const matchesFilter = filter === 'all' || (filter === 'active' ? task.status !== 'done' : task.status === filter);
    const matchesSearch = !query || `${task.title} ${task.project} ${task.priority}`.toLowerCase().includes(query);
    return matchesFilter && matchesSearch;
  });
}

function taskTable(tasks, emptyMessage = 'No tasks match this view.') {
  if (!tasks.length) return `<div class="empty-state">${icon('tasks')}<strong>Nothing to show</strong><span>${escapeHTML(emptyMessage)}</span></div>`;
  return `<div class="task-table-wrap"><table class="task-table"><thead><tr><th>Task</th><th>Project</th><th>Status</th><th>Priority</th></tr></thead><tbody>${tasks.map(taskRow).join('')}</tbody></table></div>`;
}

function renderDashboard() {
  const overview = state.overview || {};
  const filtered = getFilteredTasks(state.dashboardFilter).slice(0, 5);
  const stats = [
    { label: 'Total tasks', value: overview.totalTasks ?? state.tasks.length, change: '+12.5%', note: 'Compared to last month', iconName: 'tasks' },
    { label: 'Completed', value: overview.completed ?? state.tasks.filter((t) => t.status === 'done').length, change: '+8.2%', note: 'Great work this week', iconName: 'checkCircle', tone: 'green' },
    { label: 'In progress', value: overview.inProgress ?? state.tasks.filter((t) => t.status === 'in-progress').length, change: 'On track', note: 'Across active projects', iconName: 'clock', tone: 'blue' },
    { label: 'Team members', value: overview.members ?? 8, change: '+2 new', note: 'Collaborating this month', iconName: 'users', tone: 'amber' },
  ];
  return `<div class="stats-grid">${stats.map(renderStatCard).join('')}</div>
    <div class="dashboard-grid">
      <div class="primary-column">
        <section class="panel chart-panel">
          <div class="panel-header"><div><h2 class="panel-title">Workspace activity</h2><p class="panel-subtitle">A look at your team's progress over time</p></div><div class="range-tabs" role="group" aria-label="Chart time range"><button type="button" data-range="7d" class="${state.range === '7d' ? 'is-active' : ''}">7 days</button><button type="button" data-range="30d" class="${state.range === '30d' ? 'is-active' : ''}">30 days</button><button type="button" data-range="90d" class="${state.range === '90d' ? 'is-active' : ''}">90 days</button></div></div>
          <div class="chart-legend"><span class="legend-dot"></span><span>Tasks completed</span><strong class="chart-total">${clampPercentage(overview.completionRate ?? 72)}% <small style="font-size:8px;color:var(--text-faint);font-weight:600">completion</small></strong></div>
          ${chartMarkup(state.range === '7d' ? [22, 29, 27, 40, 37, 52, 47, 61, 58, 73, 69, 82] : state.range === '30d' ? [15, 20, 18, 32, 27, 42, 39, 48, 46, 57, 54, 66, 62, 78] : [10, 17, 15, 26, 23, 31, 39, 35, 49, 44, 58, 55, 67, 75, 83])}
          <div class="chart-labels"><span>Mon</span><span>Tue</span><span>Wed</span><span>Thu</span><span>Fri</span><span>Sat</span><span>Sun</span></div>
        </section>
        <section class="panel task-panel">
          <div class="panel-header"><div><h2 class="panel-title">Recent tasks</h2><p class="panel-subtitle">Stay on top of the work that matters</p></div><button class="panel-action" type="button" data-view="tasks">View all ${icon('arrow')}</button></div>
          <div class="task-tabs" role="group" aria-label="Filter recent tasks"><button type="button" data-dashboard-filter="all" class="${state.dashboardFilter === 'all' ? 'is-active' : ''}">All tasks</button><button type="button" data-dashboard-filter="active" class="${state.dashboardFilter === 'active' ? 'is-active' : ''}">Active</button><button type="button" data-dashboard-filter="done" class="${state.dashboardFilter === 'done' ? 'is-active' : ''}">Completed</button></div>
          ${taskTable(filtered, 'Try another filter or create a task.')}
          <div class="panel-footer"><button type="button" data-view="tasks">Open task manager ${icon('arrow')}</button></div>
        </section>
      </div>
      <aside class="secondary-column" aria-label="Workspace summary">
        <section class="panel progress-panel"><div class="panel-header"><div><h2 class="panel-title">Project progress</h2><p class="panel-subtitle">Your active workspace overview</p></div><button class="panel-action" type="button" data-view="projects">Details ${icon('arrow')}</button></div>
          <div class="progress-overview"><div class="donut" role="img" aria-label="72 percent project completion"><strong>72%</strong></div><div class="progress-copy"><strong>You're doing great!</strong><p>Your projects are moving forward. Keep the momentum going.</p></div></div>
          <div class="project-progress-list">${state.projects.slice(0, 3).map((project, index) => { const progress = clampPercentage(project.progress); return `<div class="project-progress-item"><div class="progress-label-row"><span>${escapeHTML(project.name)}</span><strong>${progress}%</strong></div><div class="progress-track"><div class="progress-fill ${index === 1 ? 'progress-fill--blue' : index === 2 ? 'progress-fill--pink' : ''}" style="width:${progress}%"></div></div></div>`; }).join('')}</div>
        </section>
        <section class="panel activity-panel"><div class="panel-header"><div><h2 class="panel-title">Recent activity</h2><p class="panel-subtitle">The latest from your team</p></div><button class="panel-action" type="button" data-action="show-activity">See all ${icon('arrow')}</button></div>
          <div class="activity-list"><div class="activity-item"><span class="activity-avatar">JM</span><div class="activity-copy"><p><strong>Jordan Miller</strong> completed a design review.</p><small>12 minutes ago · Design system</small></div></div><div class="activity-item"><span class="activity-avatar activity-avatar--blue">SK</span><div class="activity-copy"><p><strong>Sam Kim</strong> added a new project update.</p><small>1 hour ago · Mobile application</small></div></div><div class="activity-item"><span class="activity-avatar activity-avatar--green">AL</span><div class="activity-copy"><p><strong>Alex Lee</strong> shared a new comment.</p><small>3 hours ago · Website redesign</small></div></div></div>
        </section>
        <section class="panel quick-panel"><div class="panel-header"><div><h2 class="panel-title">Quick actions</h2><p class="panel-subtitle">Jump back into your workflow</p></div></div><div class="quick-actions"><button class="quick-action" type="button" data-action="new-task"><span>${icon('plus')}</span> Add a task</button><button class="quick-action" type="button" data-view="projects"><span>${icon('folder')}</span> Projects</button><button class="quick-action" type="button" data-view="analytics"><span>${icon('analytics')}</span> Analytics</button><button class="quick-action" type="button" data-action="export-report"><span>${icon('download')}</span> Export data</button></div></section>
      </aside>
    </div>`;
}

function renderTasks() {
  const tasks = getFilteredTasks(state.taskFilter);
  const filters = [['all', 'All tasks'], ['active', 'Active'], ['todo', 'To do'], ['in-progress', 'In progress'], ['done', 'Completed']];
  return `<div class="view-toolbar"><p>${tasks.length} task${tasks.length === 1 ? '' : 's'} in this view</p><select class="filter-select" id="task-status-filter" aria-label="Filter tasks by status"><option value="all" ${state.taskFilter === 'all' ? 'selected' : ''}>All statuses</option><option value="active" ${state.taskFilter === 'active' ? 'selected' : ''}>Active only</option><option value="in-progress" ${state.taskFilter === 'in-progress' ? 'selected' : ''}>In progress</option><option value="todo" ${state.taskFilter === 'todo' ? 'selected' : ''}>To do</option><option value="done" ${state.taskFilter === 'done' ? 'selected' : ''}>Completed</option></select></div>
    <section class="panel task-list-view"><div class="panel-header"><div><h2 class="panel-title">Task manager</h2><p class="panel-subtitle">Search, prioritize and complete your work.</p></div><button class="button button--primary" type="button" data-action="new-task">${icon('plus')} New task</button></div>${taskTable(tasks, 'No tasks found. Clear your search or add a new task.')}</section>`;
}

function renderProjects() {
  const query = state.search.trim().toLowerCase();
  const projects = state.projects.filter((project) => !query || `${project.name} ${project.description}`.toLowerCase().includes(query));
  const palettes = [
    ['rgba(127, 94, 235, .12)', '#8562ec', 'layers'],
    ['rgba(81, 151, 238, .12)', '#5498ed', 'file'],
    ['rgba(37, 174, 133, .12)', '#24a982', 'sparkle'],
    ['rgba(218, 147, 91, .13)', '#d58b50', 'analytics'],
  ];
  return `<div class="view-toolbar"><p>${projects.length} active projects</p><span class="soft-pill">Updated just now</span></div><div class="project-grid">${projects.map((project, index) => {
    const palette = palettes[index % palettes.length];
    const progress = clampPercentage(project.progress);
    return `<article class="project-card"><div class="project-card-top"><span class="project-symbol" style="--project-bg:${palette[0]};--project-color:${palette[1]}">${icon(palette[2])}</span><button class="project-menu" type="button" aria-label="Project options for ${escapeHTML(project.name)}" data-project-menu="${escapeHTML(project.id)}">${icon('more')}</button></div><h3>${escapeHTML(project.name)}</h3><p>${escapeHTML(project.description)}</p><div class="project-card-meta"><span>Project progress</span><strong>${progress}%</strong></div><div class="progress-track"><div class="progress-fill" style="width:${progress}%"></div></div><div class="project-card-meta"><div class="project-members"><span>AM</span><span>JM</span><span>SK</span></div><button class="panel-action" type="button" data-project-tasks="${escapeHTML(project.name)}">View tasks ${icon('arrow')}</button></div></article>`;
  }).join('') || `<div class="empty-state">${icon('folder')}<strong>No projects found</strong><span>Try a different search phrase.</span></div>`}</div>`;
}

function renderAnalytics() {
  const overview = state.overview || {};
  const stats = [
    { label: 'Tasks completed', value: overview.completed ?? 18, change: '+8.2%', note: 'vs. previous period', iconName: 'checkCircle', tone: 'green' },
    { label: 'Active projects', value: state.projects.length, change: 'Stable', note: 'Across your workspace', iconName: 'projects', tone: 'blue' },
    { label: 'Completion rate', value: `${clampPercentage(overview.completionRate ?? 72)}%`, change: '+4.6%', note: 'vs. previous period', iconName: 'trend' },
  ];
  const breakdown = [
    ['Design', 82, ''], ['Development', 68, 'progress-fill--blue'], ['Content', 51, 'progress-fill--pink'],
  ];
  return `<div class="analytics-stat-grid">${stats.map(renderStatCard).join('')}</div><div class="analytics-grid"><section class="panel analytics-large"><div class="panel-header" style="padding:0"><div><h2 class="panel-title">Completion trend</h2><p class="panel-subtitle">A snapshot of delivery across your workspace</p></div><span class="soft-pill">Last 30 days</span></div>${chartMarkup([12, 18, 16, 28, 24, 39, 34, 44, 40, 55, 52, 63, 59, 77, 72, 86], true)}<div class="chart-labels"><span>Week 1</span><span>Week 2</span><span>Week 3</span><span>Week 4</span></div></section><div class="analytics-side"><section class="panel"><div class="panel-header"><div><h2 class="panel-title">Work distribution</h2><p class="panel-subtitle">Progress by workstream</p></div></div><div class="analytics-breakdown">${breakdown.map(([label, value, extra]) => `<div class="breakdown-row"><div class="breakdown-top"><span>${label}</span><strong>${value}%</strong></div><div class="progress-track"><div class="progress-fill ${extra}" style="width:${value}%"></div></div></div>`).join('')}</div></section><section class="panel"><div class="panel-header"><div><h2 class="panel-title">Workspace health</h2><p class="panel-subtitle">A quick operational summary</p></div></div><div class="analytics-breakdown"><div class="breakdown-top"><span>Open tasks</span><strong>${state.tasks.filter((t) => t.status !== 'done').length}</strong></div><div class="breakdown-top"><span>Overdue tasks</span><strong>0</strong></div><div class="breakdown-top"><span>Team members</span><strong>${overview.members ?? 8}</strong></div><div class="breakdown-top"><span>System status</span><span class="footer-status"><i></i> Healthy</span></div></div></section></div></div>`;
}

function renderSettings() {
  return `<div class="settings-grid"><section class="panel settings-panel"><h2>Workspace preferences</h2><p>Control how AXRNET Studio keeps you informed.</p><div class="settings-row"><div class="settings-row-copy"><strong>Email notifications</strong><small>Receive important project updates by email.</small></div><button class="switch" type="button" role="switch" aria-checked="true" data-setting="email" aria-label="Email notifications"></button></div><div class="settings-row"><div class="settings-row-copy"><strong>Weekly summary</strong><small>Get a weekly overview of your workspace.</small></div><button class="switch" type="button" role="switch" aria-checked="false" data-setting="weekly" aria-label="Weekly summary"></button></div><div class="settings-row"><div class="settings-row-copy"><strong>Task reminders</strong><small>Be reminded about tasks approaching their due date.</small></div><button class="switch" type="button" role="switch" aria-checked="true" data-setting="reminders" aria-label="Task reminders"></button></div><div class="settings-row"><div class="settings-row-copy"><strong>Reduce interface motion</strong><small>Use fewer animated transitions in the workspace.</small></div><button class="switch" type="button" role="switch" aria-checked="${safelyReadPreference('axrnet-reduced-motion', 'false') === 'true'}" data-setting="motion" aria-label="Reduce interface motion"></button></div></section><div class="analytics-side"><section class="panel settings-panel"><h2>Appearance</h2><p>Choose a workspace theme.</p><div class="theme-preview"><button type="button" class="theme-choice ${state.theme === 'light' ? 'is-active' : ''}" data-theme-choice="light"><span class="theme-swatch"><i></i><i></i></span>Light</button><button type="button" class="theme-choice ${state.theme === 'dark' ? 'is-active' : ''}" data-theme-choice="dark"><span class="theme-swatch theme-swatch--dark"><i></i><i></i></span>Dark</button></div></section><section class="panel settings-panel"><h2>About this demo</h2><p>AXRNET Studio UI preview</p><div class="breakdown-top"><span>Version</span><strong>0.9.7</strong></div><div class="breakdown-top" style="margin-top:13px"><span>Data storage</span><strong>In-memory demo API</strong></div><div class="breakdown-top" style="margin-top:13px"><span>Framework</span><strong>AXRNET</strong></div></section></div></div>`;
}

function updateSearch(value) {
  state.search = value;
  if (state.activeView === 'dashboard' || state.activeView === 'tasks' || state.activeView === 'projects') render();
}

function openTaskModal() {
  closePopovers();
  if (typeof taskModal.showModal === 'function') taskModal.showModal();
  else taskModal.setAttribute('open', '');
  requestAnimationFrame(() => $('#task-title').focus());
}
function closeModal() {
  if (typeof taskModal.close === 'function' && taskModal.open) taskModal.close();
  else taskModal.removeAttribute('open');
}
function showToast(message, kind = 'success') {
  const region = $('#toast-region');
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.innerHTML = `<span class="toast-icon">${icon(kind === 'success' ? 'check' : 'sparkle')}</span><span>${escapeHTML(message)}</span>`;
  region.append(toast);
  window.setTimeout(() => toast.remove(), 3400);
}
function closePopovers() {
  $('#profile-menu').hidden = true;
  $('#notification-popover').hidden = true;
  $('#profile-switcher').setAttribute('aria-expanded', 'false');
  $('#top-profile-button').setAttribute('aria-expanded', 'false');
  $('#notification-button').setAttribute('aria-expanded', 'false');
}
function toggleMenu(id, trigger) {
  const element = $(id);
  const willOpen = element.hidden;
  closePopovers();
  element.hidden = !willOpen;
  trigger.setAttribute('aria-expanded', String(willOpen));
}
function openMobileSidebar() {
  $('#sidebar').classList.add('is-open');
  $('#mobile-scrim').hidden = false;
  $('#mobile-menu-button').setAttribute('aria-expanded', 'true');
  $('#sidebar-close').focus();
}
function closeMobileSidebar() {
  const wasOpen = $('#sidebar').classList.contains('is-open');
  $('#sidebar').classList.remove('is-open');
  $('#mobile-scrim').hidden = true;
  $('#mobile-menu-button').setAttribute('aria-expanded', 'false');
  if (wasOpen) $('#mobile-menu-button').focus();
}

async function toggleTask(id) {
  const task = state.tasks.find((item) => item.id === id);
  if (!task) return;
  const nextStatus = task.status === 'done' ? 'in-progress' : 'done';
  try {
    const updated = await api(`/api/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ status: nextStatus }) });
    state.tasks = state.tasks.map((item) => item.id === id ? updated : item);
    state.overview = await api('/api/overview');
    render();
    showToast(nextStatus === 'done' ? 'Task marked as completed.' : 'Task moved back to in progress.');
  } catch (error) { showToast(error.message, 'error'); }
}

async function createTask(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = $('#create-task-button');
  const formData = new FormData(form);
  const payload = {
    title: String(formData.get('title') || '').trim(),
    project: String(formData.get('project') || 'Website redesign'),
    priority: String(formData.get('priority') || 'medium'),
  };
  if (!payload.title) { $('#task-title').focus(); return; }
  submit.disabled = true;
  try {
    const created = await api('/api/tasks', { method: 'POST', body: JSON.stringify(payload) });
    state.tasks = [created, ...state.tasks];
    state.overview = await api('/api/overview');
    state.search = '';
    state.taskFilter = 'all';
    $('#global-search').value = '';
    form.reset();
    closeModal();
    setActiveView('tasks');
    showToast('Your new task has been created.');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    submit.disabled = false;
  }
}

function exportReport() {
  const rows = [['Task', 'Project', 'Status', 'Priority'], ...state.tasks.map((task) => [task.title, task.project, statusText(task.status), task.priority])];
  const csv = rows.map((row) => row.map((cell) => {
    const safe = safeCsvCell(cell);
    return `"${safe.replace(/"/g, '""')}"`;
  }).join(',')).join('\r\n');
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'axrnet-workspace-report.csv';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Workspace report exported.');
}

function onAction(action) {
  const actions = {
    'new-task': openTaskModal,
    'close-modal': closeModal,
    'export-report': exportReport,
    'open-settings': () => setActiveView('settings'),
    'show-upgrade': () => showToast('Workspace plans will be available in a future release.', 'info'),
    'show-signout': () => showToast('Sign-out is not connected in this demo.', 'info'),
    'show-activity': () => showToast('The activity feed is planned for a future release.', 'info'),
    'mark-notifications': () => {
      state.notificationsRead = true;
      $('.notification-dot').hidden = true;
      $('#notification-popover').hidden = true;
      $('#notification-button').setAttribute('aria-expanded', 'false');
      showToast('Notifications marked as read.');
    },
    retry: loadWorkspace,
  };
  (actions[action] || (() => {}))();
}

function handleClick(event) {
  const nav = event.target.closest('[data-view]');
  if (nav) { setActiveView(nav.dataset.view); return; }
  const action = event.target.closest('[data-action]');
  if (action) { onAction(action.dataset.action); return; }
  const taskToggle = event.target.closest('[data-task-toggle]');
  if (taskToggle) { toggleTask(taskToggle.dataset.taskToggle); return; }
  const dashboardFilter = event.target.closest('[data-dashboard-filter]');
  if (dashboardFilter) { state.dashboardFilter = dashboardFilter.dataset.dashboardFilter; render(); return; }
  const range = event.target.closest('[data-range]');
  if (range) { state.range = range.dataset.range; render(); return; }
  const themeChoice = event.target.closest('[data-theme-choice]');
  if (themeChoice) { setTheme(themeChoice.dataset.themeChoice); render(); return; }
  const projectTasks = event.target.closest('[data-project-tasks]');
  if (projectTasks) { state.search = projectTasks.dataset.projectTasks; $('#global-search').value = state.search; state.taskFilter = 'all'; setActiveView('tasks'); return; }
  const projectMenu = event.target.closest('[data-project-menu]');
  if (projectMenu) { showToast('Project actions will be added with the project service.', 'info'); return; }
  const setting = event.target.closest('[data-setting]');
  if (setting) {
    const next = setting.getAttribute('aria-checked') !== 'true';
    setting.setAttribute('aria-checked', String(next));
    if (setting.dataset.setting === 'motion') {
      safelyWritePreference('axrnet-reduced-motion', String(next));
      document.documentElement.classList.toggle('reduce-motion', next);
    }
    showToast(`${setting.getAttribute('aria-label')} ${next ? 'enabled' : 'disabled'}.`, 'info');
  }
}

function bindEvents() {
  document.addEventListener('click', handleClick);
  $('#task-form').addEventListener('submit', createTask);
  $('#global-search').addEventListener('input', (event) => updateSearch(event.target.value));
  $('.search-box').addEventListener('click', () => {
    if (window.matchMedia('(max-width: 700px)').matches) {
      $('.search-box').classList.add('is-open');
      $('#global-search').focus();
    }
  });
  $('#theme-button').addEventListener('click', () => setTheme(state.theme === 'dark' ? 'light' : 'dark'));
  $('#notification-button').addEventListener('click', (event) => toggleMenu('#notification-popover', event.currentTarget));
  $('#profile-switcher').addEventListener('click', (event) => toggleMenu('#profile-menu', event.currentTarget));
  $('#top-profile-button').addEventListener('click', (event) => {
    const menu = $('#profile-menu');
    const willOpen = menu.hidden;
    closePopovers();
    menu.hidden = !willOpen;
    $('#top-profile-button').setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      const rect = $('#top-profile-button').getBoundingClientRect();
      menu.style.position = 'fixed';
      menu.style.top = `${Math.min(rect.bottom + 8, window.innerHeight - 175)}px`;
      menu.style.right = '24px';
      menu.style.bottom = 'auto';
    }
  });
  $('#mobile-menu-button').addEventListener('click', openMobileSidebar);
  $('#sidebar-close').addEventListener('click', closeMobileSidebar);
  $('#mobile-scrim').addEventListener('click', closeMobileSidebar);
  window.matchMedia('(min-width: 961px)').addEventListener('change', (event) => {
    if (!event.matches) shell.classList.remove('sidebar-collapsed');
    else if (safelyReadPreference('axrnet-sidebar-collapsed', 'false') === 'true') shell.classList.add('sidebar-collapsed');
  });
  $('#collapse-button').addEventListener('click', () => {
    shell.classList.toggle('sidebar-collapsed');
    safelyWritePreference('axrnet-sidebar-collapsed', String(shell.classList.contains('sidebar-collapsed')));
    $('#collapse-button').setAttribute('aria-label', shell.classList.contains('sidebar-collapsed') ? 'Expand sidebar' : 'Collapse sidebar');
  });
  document.addEventListener('change', (event) => {
    if (event.target.matches('#task-status-filter')) { state.taskFilter = event.target.value; render(); }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) && !taskModal.open) {
      event.preventDefault(); $('#global-search').focus();
    }
    if (event.key === 'Escape') { closePopovers(); closeMobileSidebar(); }
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.popover-anchor') && !event.target.closest('#profile-switcher') && !event.target.closest('#top-profile-button') && !event.target.closest('#profile-menu')) closePopovers();
  });
  $('#workspace-switcher').addEventListener('click', () => showToast('Workspace switching is planned for a future release.', 'info'));
}

function init() {
  $$('[data-icon]').forEach((element) => {
    const name = element.dataset.icon.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    element.innerHTML = icon(name);
  });
  setTheme(safelyReadPreference('axrnet-theme', 'light'));
  if (safelyReadPreference('axrnet-sidebar-collapsed', 'false') === 'true' && window.matchMedia('(min-width: 961px)').matches) shell.classList.add('sidebar-collapsed');
  if (safelyReadPreference('axrnet-reduced-motion', 'false') === 'true') document.documentElement.classList.add('reduce-motion');
  bindEvents();
  const now = new Date();
  $('#current-date').textContent = `YOUR WORKSPACE · ${new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' }).format(now).toUpperCase()}`;
  loadWorkspace();
}

init();
