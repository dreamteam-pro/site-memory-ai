/* SITE MEMORY AI — поиск архивных фотографий в открытых архивах.

   Источники: Wikimedia Commons (основной) и Openverse (дополнительный).
   Оба отдают CORS-заголовки и не требуют ключа, поэтому страница обращается
   к ним напрямую из браузера пользователя.

   Политика: показываем только то, что пришло из архива вместе с лицензией
   и автором. Подпись к снимку обязательна и переносится во все места,
   где снимок потом используется (слайдер сравнения, публикация идеи). */

(function (SM) {

  const AR = {};
  SM.archive = AR;

  const COMMONS   = 'https://commons.wikimedia.org/w/api.php';
  const OPENVERSE = 'https://api.openverse.org/v1/images/';

  /* Доступность сети для страницы определяется только по факту запроса:
     'unknown' — ещё не пробовали, 'ok' — архив отвечает,
     'blocked' — запрос не прошёл (CSP, сеть или сам сервис). */
  AR.state = 'unknown';
  AR.lastError = null;

  function qs(p) {
    return Object.keys(p)
      .filter(k => p[k] !== undefined && p[k] !== null)
      .map(k => encodeURIComponent(k) + '=' + encodeURIComponent(p[k]))
      .join('&');
  }

  /* Значения extmetadata приходят с HTML-разметкой: вырезаем теги и
     оставляем только текст. Ничего из архива не попадает в innerHTML. */
  function plain(v, max) {
    if (v === null || v === undefined) return null;
    let s = String(v);
    s = s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' ');
    s = s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
         .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'");
    s = s.replace(/\s+/g, ' ').trim();
    if (!s) return null;
    return s.slice(0, max || 300);
  }

  function year(s) {
    if (!s) return null;
    const m = String(s).match(/\b(1[5-9]\d{2}|20[0-4]\d)\b/);
    return m ? parseInt(m[1], 10) : null;
  }

  function httpsOnly(u) {
    return (typeof u === 'string' && u.indexOf('https://') === 0) ? u : null;
  }

  async function getJSON(url, timeout) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeout || 14000);
    try {
      const r = await fetch(url, { mode: 'cors', credentials: 'omit', signal: ctl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      AR.state = 'ok'; AR.lastError = null;
      return j;
    } catch (e) {
      if (e && e.name === 'AbortError') {
        AR.lastError = 'Архив не ответил за 14 секунд.';
      } else {
        AR.state = 'blocked';
        AR.lastError = 'Страница не смогла обратиться к архиву напрямую: ' +
                       ((e && e.message) || 'сетевая ошибка') + '.';
      }
      throw e;
    } finally { clearTimeout(t); }
  }

  /* ------------------------------------------------- Wikimedia Commons */
  async function commons(query, limit) {
    const url = COMMONS + '?' + qs({
      action: 'query', format: 'json', formatversion: 2, origin: '*',
      generator: 'search',
      gsrsearch: 'filetype:bitmap ' + query,
      gsrnamespace: 6,
      gsrlimit: limit || 14,
      prop: 'imageinfo',
      iiprop: 'url|mime|size|extmetadata',
      iiurlwidth: 1200,
      iiextmetadatafilter: [
        'Artist', 'LicenseShortName', 'UsageTerms', 'License',
        'DateTimeOriginal', 'DateTime', 'ImageDescription', 'Credit',
        'AttributionRequired', 'Restrictions'
      ].join('|')
    });
    const j = await getJSON(url);
    const pages = (j && j.query && j.query.pages) || [];
    const out = [];
    pages.forEach(pg => {
      const ii = pg.imageinfo && pg.imageinfo[0];
      if (!ii) return;
      if (!/^image\/(jpeg|png|webp)$/.test(ii.mime || '')) return;
      const m = ii.extmetadata || {};
      const val = k => (m[k] && m[k].value !== undefined) ? m[k].value : null;
      const thumb = httpsOnly(ii.thumburl) || httpsOnly(ii.url);
      if (!thumb) return;
      const d = val('DateTimeOriginal') || val('DateTime');
      out.push({
        source: 'Wikimedia Commons',
        id: 'c:' + pg.pageid,
        title: plain(pg.title ? pg.title.replace(/^File:/, '') : '', 160) || 'Без названия',
        thumb: thumb,
        full: httpsOnly(ii.url) || thumb,
        page: httpsOnly(ii.descriptionurl),
        width: ii.width || null,
        height: ii.height || null,
        author: plain(val('Artist'), 160),
        license: plain(val('LicenseShortName') || val('UsageTerms'), 90),
        date: plain(d, 60),
        year: year(d),
        description: plain(val('ImageDescription'), 400),
        credit: plain(val('Credit'), 160),
        restrictions: plain(val('Restrictions'), 160)
      });
    });
    return out;
  }

  /* -------------------------------------------------------- Openverse */
  async function openverse(query, limit) {
    const url = OPENVERSE + '?' + qs({
      q: query, page_size: limit || 10, mature: 'false',
      license_type: 'all-cc,commercial,modification'
    });
    const j = await getJSON(url);
    const res = (j && j.results) || [];
    return res.map(r => {
      const thumb = httpsOnly(r.thumbnail) || httpsOnly(r.url);
      if (!thumb) return null;
      return {
        source: plain(r.source || 'Openverse', 60) || 'Openverse',
        id: 'o:' + r.id,
        title: plain(r.title, 160) || 'Без названия',
        thumb: thumb,
        full: httpsOnly(r.url) || thumb,
        page: httpsOnly(r.foreign_landing_url),
        width: r.width || null, height: r.height || null,
        author: plain(r.creator, 160),
        license: plain(((r.license || '') + ' ' + (r.license_version || '')).toUpperCase(), 90),
        date: plain(r.date_created, 60),
        year: year(r.date_created),
        description: null,
        credit: plain(r.attribution, 220),
        restrictions: null
      };
    }).filter(Boolean);
  }

  /* --------------------------------------------------------- сортировка
     Нам нужны именно архивные снимки, поэтому раньше по дате — выше.
     Снимки без даты уходят в конец: дату придётся проверять вручную. */
  function rank(items) {
    const now = new Date().getFullYear();
    return items.slice().sort((a, b) => {
      const ay = a.year, by = b.year;
      if (ay && by) return ay - by;
      if (ay && !by) return -1;
      if (!ay && by) return 1;
      return 0;
    }).map(it => {
      it.archival = it.year ? (now - it.year >= 15) : null;
      return it;
    });
  }

  /* --------------------------------------------------------------- поиск
     queries: массив строк (их готовит модель в Memory View).
     Запросы идут по очереди, результаты объединяются и чистятся от дублей. */
  AR.find = async function (queries, opts) {
    opts = opts || {};
    const list = (queries || []).filter(q => typeof q === 'string' && q.trim()).slice(0, 4);
    if (!list.length) return { items: [], tried: [], errors: ['Нет поисковых запросов'] };

    const seen = {}, items = [], tried = [], errors = [];
    let primaryOk = false, primaryBlocked = false;

    for (let i = 0; i < list.length; i++) {
      const q = list[i].trim().slice(0, 180);
      tried.push(q);
      try {
        const got = await commons(q, opts.perQuery || 12);
        primaryOk = true;
        got.forEach(it => { if (!seen[it.id]) { seen[it.id] = 1; items.push(it); } });
      } catch (e) {
        errors.push('Commons · «' + q + '»: ' + (AR.lastError || 'запрос не прошёл'));
        if (!primaryOk && AR.state === 'blocked') { primaryBlocked = true; break; }
      }
      if (items.length >= (opts.enough || 18)) break;
    }

    /* Openverse подключаем, только если Commons дал мало.
       Его отказ не делает поиск неудачным: это дополнительный источник. */
    if (primaryOk && items.length < 6) {
      for (let i = 0; i < Math.min(2, list.length); i++) {
        try {
          const got = await openverse(list[i].trim().slice(0, 180), 10);
          got.forEach(it => { if (!seen[it.id]) { seen[it.id] = 1; items.push(it); } });
        } catch (e) {
          errors.push('Openverse (дополнительный источник): ' + (AR.lastError || 'запрос не прошёл'));
          break;
        }
      }
    }

    /* Итог считаем по основному источнику, а не по последнему запросу */
    const state = (primaryOk || items.length) ? 'ok' : (primaryBlocked ? 'blocked' : 'empty');
    AR.state = state === 'blocked' ? 'blocked' : 'ok';
    return { items: rank(items), tried: tried, errors: errors, state: state };
  };

  /* ------------------------------------------------- загрузка выбранного
     Берём байты снимка, уменьшаем до 1600 px и получаем dataURL —
     в таком виде снимок живёт в проекте и уходит модели на сравнение. */
  AR.take = async function (item) {
    const urls = [item.full, item.thumb].filter(Boolean);
    let lastErr = null;
    for (let i = 0; i < urls.length; i++) {
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 25000);
        let blob;
        try {
          const r = await fetch(urls[i], { mode: 'cors', credentials: 'omit', signal: ctl.signal });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          blob = await r.blob();
        } finally { clearTimeout(t); }
        if (!blob || !/^image\//.test(blob.type || '')) throw new Error('Это не изображение');
        const im = await SM.readImage(blob, 1600);
        return {
          dataURL: im.dataURL, w: im.w, h: im.h,
          credit: AR.creditLine(item),
          meta: {
            source: item.source, title: item.title, page: item.page,
            author: item.author, license: item.license, date: item.date, year: item.year
          }
        };
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('Не удалось загрузить снимок');
  };

  /* Превью: сначала прямая ссылка, при отказе — байты через fetch и blob:.
     Так миниатюра показывается даже там, где прямой адрес архива
     не разрешён политикой безопасности страницы. */
  AR.showThumb = function (imgEl, item, onFail) {
    let retried = false;
    imgEl.addEventListener('error', async function () {
      if (retried) { if (onFail) onFail(); return; }
      retried = true;
      try {
        const r = await fetch(item.thumb, { mode: 'cors', credentials: 'omit' });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const b = await r.blob();
        imgEl.src = URL.createObjectURL(b);
      } catch (e) {
        imgEl.removeAttribute('src');
        if (onFail) onFail();
      }
    });
    imgEl.src = item.thumb;
  };

  /* Подпись, которую обязаны показывать рядом со снимком */
  AR.creditLine = function (item) {
    const parts = [];
    if (item.title) parts.push(item.title);
    if (item.author) parts.push(item.author);
    if (item.license) parts.push(item.license);
    if (item.source) parts.push(item.source);
    return parts.join(' · ').slice(0, 300);
  };

})(window.SM);
