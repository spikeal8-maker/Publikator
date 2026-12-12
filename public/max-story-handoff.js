// A handoff for channel owners. MAX confirms delivery of the post only.
export function mountMaxStoryHelp(row, post, target) {
  if (post.publication_kind !== 'FEED' || target.platform !== 'max' || !target.enabled
    || target.state !== 'PUBLISHED' || !target.external_id) return;

  const details = document.createElement('details');
  details.className = 'max-story-help';
  const add = (tag, text) => {
    const element = document.createElement(tag);
    element.textContent = text;
    details.append(element);
    return element;
  };
  add('summary', 'Как добавить в историю MAX');
  const date = new Date(target.published_at);
  const time = target.published_at && Number.isFinite(date.getTime())
    ? ' · ' + date.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) + ' по вашему времени'
    : '';
  add('p', target.account_name + time);
  add('p', 'Для своего канала откройте этот пост в MAX на Android. Нажмите «Поделиться» → «Репост в историю» и подтвердите публикацию на телефоне.');

  // Never synthesize a URL from a private chat ID or a message ID.
  const url = target.external_url;
  if (typeof url === 'string' && /^https:\/\/max\.ru\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/.test(url)) {
    const link = add('a', 'Открыть пост в MAX');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  } else {
    const text = (target.override_text || post.body || '').trim().split(/\r?\n/, 1)[0];
    const phrase = Array.from(text).slice(0, 60).join('').trim();
    if (phrase) {
      add('p', 'Найдите пост в канале по фразе «' + phrase + '»');
      const copy = add('button', 'Скопировать фразу для поиска');
      copy.type = 'button';
      copy.className = 'secondary';
      const status = add('span', '');
      status.setAttribute('role', 'status');
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(phrase);
          status.textContent = 'Фраза скопирована';
        } catch {
          status.textContent = 'Выделите фразу выше и скопируйте вручную.';
        }
      });
    }
  }
  row.append(details);
}
