/**
 * Dashboard single-page HTML app
 */

export const DASHBOARD_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>ClawBuddy Dashboard 🦞</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js"></script>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #0f1117;
      color: #e4e4e7;
      min-height: 100vh;
    }
    .header {
      background: linear-gradient(135deg, #1a1b2e 0%, #16213e 100%);
      padding: 20px 32px;
      border-bottom: 1px solid #2a2d3e;
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .header h1 { font-size: 24px; font-weight: 700; }
    .header .mode-badge {
      background: #3b82f6;
      color: white;
      padding: 4px 12px;
      border-radius: 12px;
      font-size: 13px;
      font-weight: 600;
    }
    .nav {
      display: flex;
      gap: 0;
      background: #1a1b2e;
      border-bottom: 1px solid #2a2d3e;
      padding: 0 32px;
    }
    .nav button {
      background: none;
      border: none;
      color: #9ca3af;
      padding: 12px 20px;
      cursor: pointer;
      font-size: 14px;
      border-bottom: 2px solid transparent;
      transition: all 0.2s;
    }
    .nav button:hover { color: #e4e4e7; }
    .nav button.active { color: #3b82f6; border-bottom-color: #3b82f6; }
    .content { padding: 24px 32px; max-width: 1200px; margin: 0 auto; }
    .panel { display: none; }
    .panel.active { display: block; }
    .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-bottom: 24px; }
    .card {
      background: #1a1b2e;
      border: 1px solid #2a2d3e;
      border-radius: 12px;
      padding: 20px;
    }
    .card .label { font-size: 13px; color: #9ca3af; margin-bottom: 4px; }
    .card .value { font-size: 28px; font-weight: 700; }
    .card .value.green { color: #22c55e; }
    .card .value.blue { color: #3b82f6; }
    .card .value.orange { color: #f59e0b; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 10px 14px; text-align: left; border-bottom: 1px solid #2a2d3e; }
    th { color: #9ca3af; font-weight: 600; font-size: 13px; text-transform: uppercase; }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 600;
    }
    .badge.collecting { background: #1e3a5f; color: #60a5fa; }
    .badge.validating { background: #3b2f1e; color: #f59e0b; }
    .badge.validated { background: #1a3a2a; color: #22c55e; }
    .badge.offloaded { background: #2a1a3a; color: #a78bfa; }
    .badge.pass { background: #1a3a2a; color: #22c55e; }
    .badge.fail { background: #3a1a1a; color: #ef4444; }
    button.action {
      background: #3b82f6;
      color: white;
      border: none;
      padding: 6px 14px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 13px;
    }
    button.action:hover { background: #2563eb; }
    button.action.danger { background: #ef4444; }
    button.action.danger:hover { background: #dc2626; }
    button.action.green { background: #22c55e; }
    button.action.green:hover { background: #16a34a; }
    .chart-container { background: #1a1b2e; border-radius: 12px; padding: 20px; border: 1px solid #2a2d3e; }
    .section-title { font-size: 18px; font-weight: 600; margin: 24px 0 12px; }
    .empty { color: #6b7280; text-align: center; padding: 40px; }
    .text-ellipsis { max-width: 200px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .id-cell { font-family: monospace; font-size: 12px; color: #6b7280; max-width: 80px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pagination-btn { background: #1a1b2e; color: #e4e4e7; border: 1px solid #2a2d3e; padding: 4px 12px; border-radius: 6px; cursor: pointer; font-size: 13px; }
    .pagination-btn:hover { background: #2a2d3e; }
    .pagination-btn:disabled { opacity: 0.4; cursor: not-allowed; }
  </style>
</head>
<body>
  <div class="header">
    <h1>🦞 ClawBuddy</h1>
    <span class="mode-badge" id="mode-badge">Loading...</span>
    <span style="flex:1"></span>
    <span style="color:#6b7280;font-size:13px" id="api-info"></span>
  </div>

  <div class="nav">
    <button class="active" onclick="showPanel('overview')">概览</button>
    <button onclick="showPanel('labels')">任务类型</button>
    <button onclick="showPanel('data')">数据</button>
    <button onclick="showPanel('validation')">验证</button>
    <button onclick="showPanel('skills')">Skills</button>
    <button onclick="showPanel('router')">路由</button>
  </div>

  <div class="content">
    <!-- Overview -->
    <div class="panel active" id="panel-overview">
      <div class="cards" id="overview-cards"></div>
      <div class="section-title">最近验证</div>
      <table id="recent-validations">
        <thead><tr><th>时间</th><th>任务类型</th><th>模型</th><th>结果</th><th>原因</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>

    <!-- Task Labels -->
    <div class="panel" id="panel-labels">
      <div class="section-title">任务类型列表</div>
      <table id="labels-table">
        <thead><tr><th>标签</th><th>数量</th><th>阶段</th><th>验证通过</th><th>验证失败</th><th>操作</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>

    <!-- Data -->
    <div class="panel" id="panel-data">
      <div class="cards" id="data-cards"></div>

      <div class="section-title">数据筛选</div>
      <div style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap;margin-bottom:16px;background:#1a1b2e;border:1px solid #2a2d3e;border-radius:12px;padding:16px;">
        <div>
          <label style="font-size:12px;color:#9ca3af;display:block;margin-bottom:4px;">标签</label>
          <select id="filter-label" style="background:#0f1117;color:#e4e4e7;border:1px solid #2a2d3e;border-radius:6px;padding:6px 10px;font-size:13px;min-width:140px;">
            <option value="">全部</option>
          </select>
        </div>
        <div>
          <label style="font-size:12px;color:#9ca3af;display:block;margin-bottom:4px;">开始日期</label>
          <input type="date" id="filter-from" style="background:#0f1117;color:#e4e4e7;border:1px solid #2a2d3e;border-radius:6px;padding:6px 10px;font-size:13px;">
        </div>
        <div>
          <label style="font-size:12px;color:#9ca3af;display:block;margin-bottom:4px;">结束日期</label>
          <input type="date" id="filter-to" style="background:#0f1117;color:#e4e4e7;border:1px solid #2a2d3e;border-radius:6px;padding:6px 10px;font-size:13px;">
        </div>
        <button class="action" onclick="loadDataPreview(1)">筛选</button>
        <button class="action green" onclick="downloadData('jsonl')">下载 JSONL</button>
        <button class="action" style="background:#a78bfa;" onclick="downloadData('llamafactory')">下载 LLaMA-Factory</button>
      </div>

      <div class="section-title">数据预览</div>
      <table id="data-preview-table">
        <thead><tr><th>ID</th><th>标签</th><th>用户消息</th><th>助手回复</th><th>模型</th><th>时间</th></tr></thead>
        <tbody></tbody>
      </table>
      <div id="data-pagination" style="display:flex;align-items:center;gap:12px;margin-top:12px;color:#9ca3af;font-size:13px;"></div>

      <div class="section-title">标签分布</div>
      <div class="chart-container" style="max-width:600px;height:300px">
        <canvas id="label-chart"></canvas>
      </div>
    </div>

    <!-- Validation -->
    <div class="panel" id="panel-validation">
      <div class="section-title">验证记录</div>
      <table id="validation-table">
        <thead><tr><th>时间</th><th>任务类型</th><th>模型</th><th>结果</th><th>原因</th><th>Skills</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>

    <!-- Skills -->
    <div class="panel" id="panel-skills">
      <div class="section-title">生成的 Skills</div>
      <table id="skills-table">
        <thead><tr><th>名称</th><th>路径</th><th>操作</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>

    <!-- Router -->
    <div class="panel" id="panel-router">
      <div class="section-title">路由控制</div>
      <p style="color:#9ca3af;margin-bottom:16px">选择哪些任务类型使用 cheap model (offload)</p>
      <table id="router-table">
        <thead><tr><th>任务类型</th><th>阶段</th><th>通过率</th><th>路由</th><th>操作</th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
  </div>

  <script>
    let currentPanel = 'overview';
    let overviewData = null;

    function showPanel(name) {
      currentPanel = name;
      document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
      document.getElementById('panel-' + name).classList.add('active');
      document.querySelectorAll('.nav button').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.nav button')[
        ['overview','labels','data','validation','skills','router'].indexOf(name)
      ].classList.add('active');
      refresh();
    }

    async function refresh() {
      try {
        const overview = await fetch('/api/overview').then(r => r.json());
        overviewData = overview;
        renderOverview(overview);
        renderLabels(overview.taskTypes);
        renderValidations(overview.recentValidations);
        renderRouter(overview.taskTypes);

        const stats = await fetch('/api/data/stats').then(r => r.json());
        renderData(stats);

        const skills = await fetch('/api/skills').then(r => r.json());
        renderSkills(skills);
      } catch (err) {
        console.error('Refresh error:', err);
      }
    }

    function renderOverview(data) {
      document.getElementById('mode-badge').textContent = data.mode.toUpperCase();
      document.getElementById('api-info').textContent =
        data.primary_api.provider + '/' + data.primary_api.model + ' → ' +
        data.cheap_api.provider + '/' + data.cheap_api.model;

      const validated = data.taskTypes.filter(t => t.phase === 'validated' || t.phase === 'offloaded').length;
      document.getElementById('overview-cards').innerHTML = [
        card('总任务', data.totalTasks, 'blue'),
        card('总请求', data.totalRequests, 'blue'),
        card('任务类型', data.taskTypes.length, ''),
        card('已验证', validated, 'green'),
      ].join('');

      const tbody = document.querySelector('#recent-validations tbody');
      tbody.innerHTML = data.recentValidations.map(v =>
        '<tr><td>' + timeAgo(v.timestamp) + '</td><td>' + v.task_label +
        '</td><td>' + (v.cheap_model||'') +
        '</td><td><span class="badge ' + v.result + '">' + v.result + '</span></td>' +
        '<td>' + (v.reason||'').slice(0,60) + '</td></tr>'
      ).join('') || '<tr><td colspan="5" class="empty">暂无验证记录</td></tr>';
    }

    function renderLabels(types) {
      const tbody = document.querySelector('#labels-table tbody');
      tbody.innerHTML = types.map(t =>
        '<tr><td><strong>' + t.label + '</strong></td>' +
        '<td>' + t.task_count + '</td>' +
        '<td><span class="badge ' + t.phase + '">' + t.phase + '</span></td>' +
        '<td>' + (t.validated_count||0) + '</td>' +
        '<td>' + (t.failed_count||0) + '</td>' +
        '<td><button class="action" onclick="triggerValidation(\\'' + encodeURIComponent(t.label) + '\\')">验证</button></td></tr>'
      ).join('') || '<tr><td colspan="6" class="empty">暂无任务类型</td></tr>';
    }

    function renderData(stats) {
      document.getElementById('data-cards').innerHTML =
        card('总训练数据', stats.totalTasks, 'blue') +
        card('标签类别', stats.labelDistribution.length, '');

      // Populate label filter dropdown
      const sel = document.getElementById('filter-label');
      const currentVal = sel.value;
      sel.innerHTML = '<option value="">全部</option>' +
        stats.labelDistribution.map(l =>
          '<option value="' + escHtml(l.label) + '"' + (l.label === currentVal ? ' selected' : '') + '>' + escHtml(l.label) + ' (' + l.count + ')</option>'
        ).join('');

      // Chart
      if (stats.labelDistribution.length > 0 && typeof Chart !== 'undefined') {
        const ctx = document.getElementById('label-chart');
        if (ctx._chart) ctx._chart.destroy();
        ctx._chart = new Chart(ctx, {
          type: 'doughnut',
          data: {
            labels: stats.labelDistribution.map(l => l.label),
            datasets: [{
              data: stats.labelDistribution.map(l => l.count),
              backgroundColor: ['#3b82f6','#22c55e','#f59e0b','#ef4444','#a78bfa','#ec4899','#14b8a6','#f97316'],
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { labels: { color: '#9ca3af' } } }
          }
        });
      }

      // Load preview data
      loadDataPreview(dataCurrentPage);
    }

    let dataCurrentPage = 1;

    function getFilterParams() {
      const label = document.getElementById('filter-label').value;
      const from = document.getElementById('filter-from').value;
      const to = document.getElementById('filter-to').value;
      const params = new URLSearchParams();
      if (label) params.set('label', label);
      if (from) params.set('from', from + 'T00:00:00.000Z');
      if (to) params.set('to', to + 'T23:59:59.999Z');
      return params;
    }

    async function loadDataPreview(page) {
      dataCurrentPage = page;
      const params = getFilterParams();
      params.set('page', String(page));
      params.set('pageSize', '20');
      try {
        const data = await fetch('/api/data/preview?' + params.toString()).then(r => r.json());
        const tbody = document.querySelector('#data-preview-table tbody');
        if (data.items.length === 0) {
          tbody.innerHTML = '<tr><td colspan="6" class="empty">暂无数据</td></tr>';
        } else {
          tbody.innerHTML = data.items.map(item =>
            '<tr>' +
            '<td class="id-cell" title="' + escHtml(item.id) + '">' + escHtml(item.id.slice(0, 8)) + '</td>' +
            '<td><span class="badge collecting">' + escHtml(item.task_label) + '</span></td>' +
            '<td class="text-ellipsis" title="' + escHtml(item.user_preview) + '">' + escHtml(item.user_preview) + '</td>' +
            '<td class="text-ellipsis" title="' + escHtml(item.assistant_preview) + '">' + escHtml(item.assistant_preview) + '</td>' +
            '<td style="font-size:12px">' + escHtml(item.model) + '</td>' +
            '<td style="white-space:nowrap">' + timeAgo(item.created_at) + '</td>' +
            '</tr>'
          ).join('');
        }

        // Pagination
        const totalPages = Math.ceil(data.total / data.pageSize) || 1;
        const pag = document.getElementById('data-pagination');
        pag.innerHTML =
          '<span>共 ' + data.total + ' 条</span>' +
          '<button class="pagination-btn" onclick="loadDataPreview(' + (page - 1) + ')"' + (page <= 1 ? ' disabled' : '') + '>◀</button>' +
          '<span>' + page + ' / ' + totalPages + '</span>' +
          '<button class="pagination-btn" onclick="loadDataPreview(' + (page + 1) + ')"' + (page >= totalPages ? ' disabled' : '') + '>▶</button>';
      } catch (err) {
        console.error('Load preview error:', err);
      }
    }

    function downloadData(format) {
      const params = getFilterParams();
      params.set('format', format);
      window.open('/api/data/export?' + params.toString(), '_blank');
    }

    function escHtml(str) {
      if (!str) return '';
      return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
    }

    function renderValidations(validations) {
      const tbody = document.querySelector('#validation-table tbody');
      tbody.innerHTML = validations.map(v =>
        '<tr><td>' + timeAgo(v.timestamp) + '</td><td>' + v.task_label +
        '</td><td>' + (v.cheap_model||'') +
        '</td><td><span class="badge ' + v.result + '">' + v.result + '</span></td>' +
        '<td>' + (v.reason||'').slice(0,80) + '</td>' +
        '<td>' + (JSON.parse(v.skills_used||'[]').length || '-') + '</td></tr>'
      ).join('') || '<tr><td colspan="6" class="empty">暂无验证记录</td></tr>';
    }

    function renderSkills(skills) {
      const tbody = document.querySelector('#skills-table tbody');
      tbody.innerHTML = skills.map(s =>
        '<tr><td>' + s.name + '</td><td style="font-size:12px;color:#6b7280">' + s.path +
        '</td><td><button class="action danger" onclick="deleteSkill(\\'' + s.name + '\\')">删除</button></td></tr>'
      ).join('') || '<tr><td colspan="3" class="empty">暂无生成的 Skills</td></tr>';
    }

    function renderRouter(types) {
      const tbody = document.querySelector('#router-table tbody');
      tbody.innerHTML = types.map(t => {
        const total = (t.validated_count||0) + (t.failed_count||0);
        const passRate = total > 0 ? Math.round(t.validated_count / total * 100) + '%' : '-';
        const isOffloaded = t.phase === 'offloaded' || t.user_override === 'force_cheap';
        const encodedLabel = encodeURIComponent(t.label);
        const offloadBtn = '<button class="action ' + (isOffloaded ? 'danger' : 'green') +
          '" onclick="toggleOffload(\\'' + encodedLabel + '\\',' + !isOffloaded + ')">' +
          (isOffloaded ? '停用 Offload' : '启用 Offload') + '</button>';
        const validateBtn = t.phase !== 'offloaded' ?
          ' <button class="action" onclick="triggerValidation(\\'' + encodedLabel + '\\')" style="margin-left:4px">验证</button>' : '';
        return '<tr><td>' + t.label + '</td>' +
          '<td><span class="badge ' + t.phase + '">' + t.phase + '</span></td>' +
          '<td>' + passRate + '</td>' +
          '<td>' + (isOffloaded ? '🟢 cheap' : '🔵 primary') + '</td>' +
          '<td>' + offloadBtn + validateBtn + '</td></tr>';
      }).join('') || '<tr><td colspan="5" class="empty">暂无可路由的任务</td></tr>';
    }

    function card(label, value, color) {
      return '<div class="card"><div class="label">' + label + '</div><div class="value ' + color + '">' + value + '</div></div>';
    }

    function timeAgo(ts) {
      if (!ts) return '-';
      const d = new Date(ts);
      const now = new Date();
      const diff = Math.floor((now - d) / 1000);
      if (diff < 60) return diff + '秒前';
      if (diff < 3600) return Math.floor(diff/60) + '分钟前';
      if (diff < 86400) return Math.floor(diff/3600) + '小时前';
      return Math.floor(diff/86400) + '天前';
    }

    async function triggerValidation(label) {
      await fetch('/api/task-types/' + label + '/validate', { method: 'POST' });
      alert('验证已触发: ' + decodeURIComponent(label));
    }

    async function toggleOffload(label, enabled) {
      await fetch('/api/task-types/' + label + '/offload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled })
      });
      refresh();
    }

    async function deleteSkill(name) {
      if (!confirm('确认删除 ' + name + '?')) return;
      await fetch('/api/skills/' + name, { method: 'DELETE' });
      refresh();
    }

    // Initial load
    refresh();
    setInterval(refresh, 30000);
  </script>
</body>
</html>`;
