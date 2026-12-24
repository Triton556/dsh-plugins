// Options of the extension: what agents get only when the user switches it on here.

const RU = /^ru\b/i.test(navigator.language);
const box = document.getElementById('history');
document.getElementById('name').textContent = RU ? 'Агенты могут искать в истории браузера' : 'Agents may search the browsing history';
document.getElementById('about').textContent = RU
  ? 'Например, чтобы найти статью, которую вы читали на прошлой неделе. Закрытые от агентов сайты в поиск не попадают. Выключить можно в любой момент.'
  : 'For example to find the article you read last week. Sites that are closed to agents are left out. You can switch it off at any time.';
const show = async () => { box.checked = await chrome.permissions.contains({ permissions: ['history'] }); };
box.addEventListener('change', async () => {
  // Chrome asks here; a refusal leaves everything as it was.
  try { await (box.checked ? chrome.permissions.request({ permissions: ['history'] }) : chrome.permissions.remove({ permissions: ['history'] })); } catch { /* shown below as it is */ }
  await show();
});
show();
