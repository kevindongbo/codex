(function () {
  'use strict';

  let gateway;
  let root;
  let currentKey = '';
  const h = React.createElement;
  const Tasks = __taskStats();
  const Attendance = __attendanceBoard.createPage();

  function request(path, options) {
    return gateway.request('/feishu-team/' + path, options);
  }

  function beijingCalendarDate() {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: 'numeric', day: 'numeric'
    }).formatToParts(new Date());
    const read = name => Number(parts.find(item => item.type === name).value);
    return new Date(read('year'), read('month') - 1, read('day'));
  }

  function Module({ tab }) {
    const [state, setState] = React.useState({ pending: true });
    const [attempt, retry] = React.useState(0);
    React.useEffect(() => {
      let mounted = true;
      setState({ pending: true });
      request('status/').then(permissions => {
        if (mounted) setState({ permissions });
      }, error => {
        if (mounted) setState({ error: error.message });
      });
      return () => { mounted = false; };
    }, [attempt]);
    if (state.pending) return h('p', { className: 'empty-state', role: 'status' }, '正在读取飞书团队权限…');
    if (state.error) return h('div', { className: 'empty-state', role: 'alert' },
      h('p', null, state.error),
      h('button', { type: 'button', className: 'button secondary', onClick: () => retry(attempt + 1) }, '重试'));
    return tab === 'attendance' ? h(Attendance, { permissions: state.permissions }) : h(Tasks);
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
    currentKey = key;
    root.render(h(Module, { tab, key }));
  }

  window.DongboFeishuTeam = { mount, request, beijingCalendarDate };
})();
