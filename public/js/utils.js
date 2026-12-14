function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  // textContent ja escapa <, > e &; aspas precisam de escape manual porque
  // o resultado vai para dentro de atributos (ex: data-log='...').
  return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatDuration(seconds) {
  const secs = parseFloat(seconds);
  if (isNaN(secs)) return '-';
  if (secs < 60) return `${secs}s`;
  const min = Math.floor(secs / 60);
  const rest = Math.round(secs % 60);
  return `${min} min ${rest}s`;
}
