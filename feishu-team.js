(function () {
  'use strict';

  let gateway;
  let root;
  let currentKey = '';
  let clock;
  const listeners = new Set();
  const h = React.createElement;
  const Tasks = __taskStats();
  const Attendance = __attendanceBoard.createPage();

  function request(path, options) {
    return gateway.request('/feishu-team/' + path, options).then(payload => {
      if (Number.isFinite(payload?.serverNow) && (!clock || payload.serverNow > clock.epoch)) {
        const previous = beijingToday();
        clock = { epoch: payload.serverNow, receivedAt: Date.now() };
        const today = beijingToday();
        if (today !== previous) listeners.forEach(listener => listener(today));
      }
      return payload;
    });
  }

  function beijingToday() {
    const now = Date.now();
    const epoch = clock ? clock.epoch + Math.max(0, now - clock.receivedAt) : now;
    return new Date(epoch + 8 * 3600000).toISOString().slice(0, 10);
  }

  function beijingCalendarDate() {
    const [year, month, day] = beijingToday().split('-').map(Number);
    return new Date(year, month - 1, day);
  }

  function isoDate(date) {
    const pad = value => String(value).padStart(2, '0');
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function useDateRange() {
    const [today, setToday] = React.useState(beijingToday);
    const [preset, setPreset] = React.useState('thisMonth');
    const [custom, setCustom] = React.useState(null);
    useVisibleRefresh(() => setToday(beijingToday()), true, 30_000);
    React.useEffect(() => {
      listeners.add(setToday);
      return () => listeners.delete(setToday);
    }, []);
    const [year, month] = today.split('-').map(Number);
    const range = preset === 'custom' ? custom : preset === 'all' ? { from: '', to: '' }
      : preset === 'lastMonth' ? { from: isoDate(new Date(year, month - 2, 1)), to: isoDate(new Date(year, month - 1, 0)) }
      : { from: today.slice(0, 7) + '-01', to: today };
    function change(key, value) {
      setCustom({ ...range, [key]: value });
      setPreset('custom');
    }
    return { range, today, preset, setPreset, change };
  }

  function useVisibleRefresh(callback, enabled, interval = 300_000) {
    const latest = React.useRef(callback);
    latest.current = callback;
    React.useEffect(() => {
      if (!enabled) return undefined;
      let last = 0;
      function update() {
        const now = Date.now();
        if (document.hidden || now - last < Math.min(interval, 15_000)) return;
        last = now;
        latest.current();
      }
      window.addEventListener('focus', update);
      document.addEventListener('visibilitychange', update);
      const timer = window.setInterval(update, interval);
      return () => {
        window.clearInterval(timer);
        window.removeEventListener('focus', update);
        document.removeEventListener('visibilitychange', update);
      };
    }, [enabled, interval]);
  }

  function Module({ tab, hash }) {
    const [state, setState] = React.useState({ pending: true });
    const [attempt, retry] = React.useState(0);
    React.useEffect(() => {
      let mounted = true;
      setState({ pending: true });
      request('status/').then(permissions => {
        if (mounted) {
          setState({ permissions });
        }
      }, error => {
        if (mounted) setState({ error: error.message });
      });
      return () => { mounted = false; };
    }, [attempt]);
    if (state.pending) return h('p', { className: 'empty-state', role: 'status' }, '正在读取飞书团队权限…');
    if (state.error) return h('div', { className: 'empty-state', role: 'alert' },
      h('p', null, state.error),
      h('button', { type: 'button', className: 'button secondary', onClick: () => retry(attempt + 1) }, '重试'));
    return tab === 'attendance' ? h(Attendance, { permissions: state.permissions }) : h(Tasks, { hash });
  }

  function mount(nextGateway, tab) {
    const container = document.getElementById('feishuTeamRoot');
    if (!container) return;
    gateway = nextGateway;
    const user = gateway && gateway.user;
    const key = tab && user ? [gateway.organizationId, user.id, user.username].join(':') : '';
    if (!tab) {
      if (root) root.render(null);
      currentKey = '';
      return;
    }
    if (!root) root = ReactDOM.createRoot(container);
    if (!user) {
      currentKey = '';
      root.render(h('p', { className: 'empty-state' }, '请登录团队账号查看任务与考勤。'));
      return;
    }
    if (key !== currentKey) root.render(null);
    if (key !== currentKey) clock = undefined;
    currentKey = key;
    root.render(h(Module, { tab, hash: window.location.hash, key }));
  }

  window.DongboFeishuTeam = { mount, request, beijingCalendarDate, useDateRange, useVisibleRefresh };
})();
