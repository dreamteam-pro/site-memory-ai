/* SITE MEMORY AI — работа с моделью Gemini через собственный прокси.

   Зачем этот файл. Внутри артефакта claude.ai модель доступна странице
   напрямую через window.claude. На своём домене (GitHub Pages и любой другой
   статический хостинг) её нет, поэтому платформа показывает «Модель
   недоступна в этом просмотре». Этот файл подставляет на место недостающей
   возможности обращение к Gemini.

   Ключ Gemini в этом файле НЕ ХРАНИТСЯ и храниться не должен: всё, что лежит
   в JavaScript страницы, видно любому посетителю. Запрос уходит на ваш
   воркер, и уже воркер добавляет ключ на своей стороне.

   Подключается ПЕРЕД core.js:
     <script src="ai-gemini.js"></script>
     <script src="core.js"></script>

   Внутри артефакта файл сам себя выключает и ничего не меняет. */

(function () {

  /* ---- адрес воркера-прокси ---------------------------------------------
     Если воркер переименуют или аккаунт сменится, меняется только эта строка. */
  var ENDPOINT = 'https://site-memory-ai.mergalinurdana.workers.dev';

  /* Внутри артефакта модель уже есть — не вмешиваемся */
  if (window.claude && typeof window.claude.use === 'function') return;

  var READY = ENDPOINT.indexOf('workers.dev') > -1 || ENDPOINT.indexOf('https://') === 0;

  /* Уровни запроса платформы -> модели Gemini.
     quick — короткие ответы, default — разбор и справка,
     complex — концепции и разметка кадра. */
  var MODELS = {
    quick:   'gemini-3.5-flash-lite',
    default: 'gemini-3.5-flash',
    complex: 'gemini-3.5-flash'
  };

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () {
        var s = String(r.result || '');
        var i = s.indexOf(',');
        resolve(i > -1 ? s.slice(i + 1) : '');
      };
      r.onerror = function () { reject(new Error('Не удалось прочитать изображение')); };
      r.readAsDataURL(blob);
    });
  }

  /* Модель иногда оборачивает JSON в ```json … ``` — снимаем обёртку */
  function unfence(t) {
    var s = String(t || '').trim();
    if (s.indexOf('```') !== 0) return s;
    s = s.replace(/^```[a-zA-Z]*\s*/, '');
    var end = s.lastIndexOf('```');
    return (end > -1 ? s.slice(0, end) : s).trim();
  }

  function fail(code, message) {
    var e = new Error(message);
    e.code = code; e.message = message;
    return e;
  }

  async function call(input, opts) {
    opts = opts || {};
    if (!READY) throw fail('not_granted', 'Адрес воркера не задан в ai-gemini.js.');

    /* Платформа передаёт либо строку, либо массив реплик */
    var parts = [];
    if (typeof input === 'string') {
      parts.push({ text: input });
    } else if (Array.isArray(input)) {
      parts.push({ text: input.map(function (m) {
        return (m && m.content) ? String(m.content) : '';
      }).join('\n\n') });
    } else {
      throw fail('error', 'Неверный запрос к модели');
    }

    var imgs = Array.isArray(opts.images) ? opts.images.filter(Boolean) : [];
    for (var i = 0; i < imgs.length && i < 4; i++) {
      var b = imgs[i];
      parts.push({ inlineData: {
        mimeType: b.type || 'image/jpeg',
        data: await blobToBase64(b)
      } });
    }

    var payload = {
      model: MODELS[opts.modelTier] || MODELS.default,
      contents: [{ role: 'user', parts: parts }],
      generationConfig: {
        responseMimeType: 'application/json',
        temperature: 0.7,
        maxOutputTokens: 8192
      }
    };

    var res;
    try {
      var ctl = new AbortController();
      var t = setTimeout(function () { ctl.abort(); }, 90000);
      try {
        res = await fetch(ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: ctl.signal
        });
      } finally { clearTimeout(t); }
    } catch (e) {
      throw fail('error', 'Не удалось связаться с сервером модели: ' +
                 ((e && e.name === 'AbortError') ? 'ответ не пришёл за 90 секунд' : 'сетевая ошибка'));
    }

    /* Тело читаем один раз и при ошибке показываем текст от сервера:
       без него по одному коду 500 непонятно, что именно чинить. */
    var raw = '';
    try { raw = await res.text(); } catch (e) {}
    var data = null;
    try { data = JSON.parse(raw); } catch (e) {}

    var srvMsg = '';
    if (data && data.error) {
      srvMsg = String(data.error.message || data.error || '').slice(0, 300);
    } else if (!data && raw) {
      srvMsg = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    }
    var tail = srvMsg ? ' — ' + srvMsg : '';

    if (res.status === 429) throw fail('rate_limited', 'Слишком много запросов подряд. Подождите минуту и повторите.' + tail);
    if (res.status === 401 || res.status === 403) throw fail('not_granted', 'Сервер модели отклонил запрос: проверьте ключ и список разрешённых адресов.' + tail);
    if (!res.ok) throw fail('error', 'Сервер модели вернул ошибку ' + res.status + '.' + tail);
    if (!data) throw fail('error', 'Ответ сервера модели не разобрался.' + tail);
    if (data.error) throw fail('error', srvMsg || 'Ошибка Gemini');

    var cand = data && data.candidates && data.candidates[0];
    if (!cand) throw fail('error', 'Модель не вернула ответ. Возможно, сработал фильтр безопасности.');

    var out = '';
    var cps = (cand.content && cand.content.parts) || [];
    for (var k = 0; k < cps.length; k++) if (cps[k] && cps[k].text) out += cps[k].text;
    if (!out) throw fail('error', 'Модель вернула пустой ответ.');
    return out;
  }

  var sample = async function (input, opts) {
    return { text: await call(input, opts), truncated: false };
  };
  sample.json = async function (input, opts) {
    var raw = await call(input, opts);
    try { return JSON.parse(unfence(raw)); }
    catch (e) { throw fail('error', 'Модель вернула не JSON. Повторите попытку.'); }
  };
  sample.limits = async function () { return { images: true }; };

  /* Сохранение файла без возможностей артефакта: обычная ссылка на скачивание */
  var downloads = {
    save: async function (o) {
      var data = o && o.data;
      var blob = (data instanceof Blob) ? data
               : new Blob([String(data == null ? '' : data)],
                          { type: (o && o.mimeType) || 'text/plain' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = (o && o.filename) || 'file';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      return true;
    }
  };

  window.claude = {
    use: async function (name) {
      if (name === 'sample') return READY ? sample : null;
      if (name === 'downloads') return downloads;
      /* db, assets и user требуют настоящего бэкенда — их здесь нет,
         платформа это корректно обработает и покажет предупреждение */
      return null;
    }
  };

})();
