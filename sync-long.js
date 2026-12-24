(function () {
  'use strict';

  var API_URL = 'https://script.google.com/macros/s/AKfycbwi8cGYlxp6Pcm8-4BB6zzSCJBM4STJ_cJF1ntk4HBXSzdM150V1IL5LmeAbMYSkS6uvw/exec';
  var APP_URL = 'https://binnu1025.github.io/weichen-amway-app/';
  var TOKEN_KEY = 'weichen_long_sync_token_v1';

  if (window.__weichenLongSyncRunning) return;
  window.__weichenLongSyncRunning = true;

  function createPanel() {
    var old = document.getElementById('wcSyncPanel');
    if (old) old.remove();
    var box = document.createElement('div');
    box.id = 'wcSyncPanel';
    box.style.cssText = [
      'position:fixed', 'left:16px', 'right:16px', 'bottom:20px', 'z-index:2147483647',
      'max-width:420px', 'margin:0 auto', 'padding:16px 18px', 'border-radius:20px',
      'background:#FFFDFB', 'color:#2E3A2F', 'border:1px solid #DFD5C7',
      'box-shadow:0 18px 42px rgba(46,58,47,0.28)',
      'font-family:-apple-system,BlinkMacSystemFont,"Noto Sans TC",sans-serif',
      'font-size:14px', 'line-height:1.55'
    ].join(';');
    box.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;">' +
        '<strong style="font-size:15px;color:#4E5D4C;">緯宸安麗日記 · 長客同步</strong>' +
        '<button id="wcSyncClose" type="button" style="border:none;background:#EFE7DD;color:#4E5D4C;border-radius:999px;width:28px;height:28px;font-weight:900;cursor:pointer;">×</button>' +
      '</div>' +
      '<div id="wcSyncMsg" style="font-weight:700;color:#4C574B;">準備掃描組織樹...</div>' +
      '<div id="wcSyncActions" style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;"></div>';
    document.body.appendChild(box);
    document.getElementById('wcSyncClose').onclick = function () {
      window.__weichenLongSyncRunning = false;
      box.remove();
    };
    return box;
  }

  function setMsg(text, isError) {
    var el = document.getElementById('wcSyncMsg');
    if (!el) return;
    el.textContent = text;
    el.style.color = isError ? '#A23E2E' : '#3E533E';
  }

  function setActions(html) {
    var el = document.getElementById('wcSyncActions');
    if (el) el.innerHTML = html || '';
  }

  function absUrl(href) {
    var u = new URL(href, window.location.href);
    if (/amway\.com\.tw$/i.test(u.hostname)) {
      return window.location.origin + u.pathname + u.search;
    }
    return u.href;
  }

  function paramOf(url, key) {
    try { return new URL(url, window.location.href).searchParams.get(key) || ''; } catch (e) { return ''; }
  }

  function txt(el) {
    return el ? String(el.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  function fetchDoc(url) {
    return fetch(url, { credentials: 'include' }).then(function (r) {
      if (!r.ok) throw new Error('讀取安麗頁面失敗（HTTP ' + r.status + '）');
      return r.text();
    }, function (err) {
      var p = '';
      try { p = new URL(url).pathname; } catch (e) {}
      throw new Error('讀取安麗頁面連線失敗（' + p + '）：' + ((err && err.message) || String(err)));
    }).then(function (html) {
      if (html.indexOf('BCerr.aspx') !== -1 || html.indexOf('請從Am-Card開啟我的事業') !== -1) {
        throw new Error('安麗登入已過期，請重新登入官網進入長客計畫後再試。');
      }
      return new DOMParser().parseFromString(html, 'text/html');
    });
  }

  function parseTreeDoc(doc, pageUrl) {
    var rows = Array.prototype.slice.call(doc.querySelectorAll('main table tr'));
    if (!rows.length) rows = Array.prototype.slice.call(doc.querySelectorAll('table tr'));
    var foldLinks = [];
    var detailTargets = [];
    var isRoot = /sopall\.aspx/i.test(pageUrl || '');

    for (var i = 1; i < rows.length; i += 1) {
      var tr = rows[i];
      var tds = tr.querySelectorAll('td');
      if (tds.length < 5) continue;

      // Row 1 is the top summary row (e.g. 陳緯宸 86 0 34), not a single distributor's direct list.
      if (i === 1) continue;

      var links = Array.prototype.slice.call(tr.querySelectorAll('a[href]'));
      var belowA = null;
      var detailA = null;
      for (var l = 0; l < links.length; l += 1) {
        var h = links[l].getAttribute('href') || '';
        if (!belowA && /below\.aspx/i.test(h)) belowA = links[l];
        if (!detailA && /(?:self|below)-existing\.aspx/i.test(h)) detailA = links[l];
      }

      // Row 2 on below.aspx links UP to parent; only follow child rows (i >= 3) downward.
      if (i >= 3 && belowA) {
        foldLinks.push(absUrl(belowA.getAttribute('href')));
      }

      var cellTexts = Array.prototype.slice.call(tds).map(function (td) { return txt(td); });
      var nameIdx = -1;
      for (var c = 0; c < cellTexts.length; c += 1) {
        if (cellTexts[c] && /[^\d\s+＋\-－]/.test(cellTexts[c])) {
          nameIdx = c;
          break;
        }
      }
      if (nameIdx < 0) continue;

      var name = cellTexts[nameIdx];
      var level = (nameIdx > 0 && /^\d+$/.test(cellTexts[nameIdx - 1]))
        ? cellTexts[nameIdx - 1]
        : (isRoot && i === 2 ? '1' : '');
      var sales = Number((cellTexts[nameIdx + 1] || '').replace(/[^0-9]/g, '')) || 0;
      var selfCnt = Number((cellTexts[nameIdx + 2] || '').replace(/[^0-9]/g, '')) || 0;
      var potCnt = Number((cellTexts[nameIdx + 3] || '').replace(/[^0-9]/g, '')) || 0;
      var detailUrl = detailA ? absUrl(detailA.getAttribute('href')) : '';

      if (detailUrl && (sales > 0 || potCnt > 0)) {
        detailTargets.push({
          name: name,
          level: level || '1',
          sales: sales,
          selfCnt: selfCnt,
          potCnt: potCnt,
          detailUrl: detailUrl,
          distHash: paramOf(detailUrl, 'distNumber') || name
        });
      }
    }
    return { foldLinks: foldLinks, detailTargets: detailTargets };
  }

  function parseExistingDoc(doc, sponsorName) {
    var out = [];
    var cards = Array.prototype.slice.call(doc.querySelectorAll('div.item-section[data-detail]'));
    cards.forEach(function (card) {
      var buyerName = txt(card.querySelector('.block--name strong')) || txt(card.querySelector('.block--name'));
      if (!buyerName || buyerName === sponsorName) return;
      var products = Array.prototype.slice.call(card.querySelectorAll('.product__group'));
      products.forEach(function (pg) {
        var prodName = txt(pg.querySelector('h3'));
        if (!prodName) return;
        var paidItems = Array.prototype.slice.call(pg.querySelectorAll('.paid__list > div.paid__item'));
        var chosen = null;
        for (var i = 0; i < paidItems.length; i += 1) {
          var orderText = txt(paidItems[i].querySelector('.paid__order'));
          var dateText = txt(paidItems[i].querySelector('.paid__date'));
          if (!orderText && dateText === '付款日期') continue;
          if (orderText || /\d{4}\/\d{2}\/\d{2}/.test(dateText)) {
            chosen = {
              period: orderText,
              payDate: dateText,
              status: txt(paidItems[i].querySelector('.paid__state'))
            };
            break;
          }
        }
        out.push({
          name: buyerName,
          sponsorName: sponsorName,
          productName: prodName,
          period: chosen ? chosen.period : '第01期',
          payDate: chosen ? chosen.payDate : ''
        });
      });
    });
    return out;
  }

  function parsePotentialDoc(doc, sponsorName, level) {
    var out = [];
    var cards = Array.prototype.slice.call(doc.querySelectorAll('div.item-section[data-detail]'));
    cards.forEach(function (card) {
      var personName = txt(card.querySelector('.block--name strong')) || txt(card.querySelector('.block--name'));
      if (!personName) return;
      var phone = txt(card.querySelector('.block--phone')).replace(/[^0-9+]/g, '');
      var amwayId = txt(card.querySelector('.block--label .h3'));
      var blocks = Array.prototype.slice.call(card.querySelectorAll('h3, h4, .product__name, .product__title'));
      var seenProd = {};
      blocks.forEach(function (heading) {
        var prod = txt(heading);
        if (!prod || prod === personName || prod === amwayId || seenProd[prod]) return;
        var container = heading.parentElement || card;
        var rawText = txt(container);
        var tagMatches = rawText.match(/(?:十二個月買五次以上|十二個月買六個以上|三個月買兩次以上)/g) || [];
        if (!tagMatches.length && container.parentElement) {
          tagMatches = txt(container.parentElement).match(/(?:十二個月買五次以上|十二個月買六個以上|三個月買兩次以上)/g) || [];
        }
        if (!tagMatches.length) return;
        var uniqTags = [];
        tagMatches.forEach(function (t) { if (uniqTags.indexOf(t) < 0) uniqTags.push(t); });
        seenProd[prod] = true;
        out.push({
          name: personName,
          sponsorName: sponsorName,
          level: level,
          amwayId: amwayId,
          phone: phone,
          productName: prod,
          tags: uniqTags
        });
      });
    });
    return out;
  }

  async function run() {
    createPanel();

    if (!/amway\.com\.tw/i.test(window.location.hostname) || !/\/bc\//i.test(window.location.pathname)) {
      setMsg('請先登入安麗官網並打開「長客計畫－組織樹狀圖」，再點這個書籤！', true);
      window.__weichenLongSyncRunning = false;
      return;
    }

    var token = '';
    try { token = localStorage.getItem(TOKEN_KEY) || ''; } catch (e) {}
    if (!token) {
      token = window.prompt('首次設定：請貼上從「緯宸安麗日記 → 設定 → 長客資料 → 複製個人同步金鑰」複製的金鑰（只需貼一次）：', '') || '';
      token = token.trim();
      if (!token) {
        setMsg('已取消同步（尚未貼上個人同步金鑰）。', true);
        window.__weichenLongSyncRunning = false;
        return;
      }
      try { localStorage.setItem(TOKEN_KEY, token); } catch (e) {}
    }

    try {
      setMsg('步驟 1/3：正在掃描組織樹狀圖...');
      var visitedTrees = {};
      var startUrl = window.location.href;
      if (!/sopall\.aspx/i.test(startUrl)) {
        var rootLink = document.querySelector('a[href*="sopall.aspx"]');
        if (rootLink) startUrl = absUrl(rootLink.getAttribute('href'));
      }
      var queue = [startUrl];
      var targetMap = {};

      while (queue.length) {
        var url = queue.shift();
        var key = /sopall\.aspx/i.test(url) ? 'ROOT' : (paramOf(url, 'distNumber') || url);
        if (visitedTrees[key]) continue;
        visitedTrees[key] = true;

        var doc = url === window.location.href ? document : await fetchDoc(url);
        var parsed = parseTreeDoc(doc, url);
        parsed.detailTargets.forEach(function (t) {
          if (!targetMap[t.distHash] || t.sales > targetMap[t.distHash].sales || t.potCnt > targetMap[t.distHash].potCnt) {
            targetMap[t.distHash] = t;
          }
        });
        parsed.foldLinks.forEach(function (nextUrl) {
          var nk = paramOf(nextUrl, 'distNumber');
          if (nk && !visitedTrees[nk]) queue.push(nextUrl);
        });
        setMsg('步驟 1/3：已掃描 ' + Object.keys(visitedTrees).length + ' 個組織節點...');
      }

      var targets = Object.keys(targetMap).map(function (k) { return targetMap[k]; });
      var orderTargets = targets.filter(function (t) { return t.sales > 0; });
      var potTargets = targets.filter(function (t) { return t.potCnt > 0; });

      var allOrders = [];
      for (var i = 0; i < orderTargets.length; i += 1) {
        var ot = orderTargets[i];
        setMsg('步驟 2/3：讀取現有訂單 (' + (i + 1) + '/' + orderTargets.length + ') ' + ot.name + '...');
        var exDoc = await fetchDoc(ot.detailUrl);
        allOrders = allOrders.concat(parseExistingDoc(exDoc, ot.name));
      }

      var allPotentials = [];
      for (var j = 0; j < potTargets.length; j += 1) {
        var pt = potTargets[j];
        setMsg('步驟 2/3：讀取潛力名單 (' + (j + 1) + '/' + potTargets.length + ') ' + pt.name + '...');
        var potUrl = pt.detailUrl.replace(/-existing\.aspx/i, '-potential.aspx');
        var potDoc = await fetchDoc(potUrl);
        allPotentials = allPotentials.concat(parsePotentialDoc(potDoc, pt.name, pt.level));
      }

      if (!allOrders.length && !allPotentials.length) {
        throw new Error('掃描完 ' + Object.keys(visitedTrees).length + ' 頁但未解析到明細（請確認目前停在「長客計畫－組織樹狀圖」）。');
      }

      setMsg('步驟 3/3：正在寫回 Google 試算表（訂單 ' + allOrders.length + ' 筆、潛力 ' + allPotentials.length + ' 筆）...');
      var res;
      try {
        res = await fetch(API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({
            method: 'syncLongCustomerFromBookmarkForWeb',
            args: [{ orders: allOrders, potentials: allPotentials }],
            sessionToken: token
          })
        });
      } catch (err) {
        throw new Error('上傳 Google 試算表連線失敗（訂單 ' + allOrders.length + ' 筆、潛力 ' + allPotentials.length + ' 筆）：' + ((err && err.message) || String(err)));
      }
      var json = await res.json();
      if (!json || !json.ok) {
        if (json && (json.code === 'UNAUTHORIZED' || json.code === 'FORBIDDEN')) {
          try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
        }
        throw new Error((json && json.error) || '寫入試算表失敗');
      }

      setMsg('✅ ' + ((json.data && json.data.message) || '同步完成！'));
      setActions(
        '<a href="' + APP_URL + '" target="_blank" style="display:inline-block;padding:9px 16px;border-radius:999px;background:#4E5D4C;color:#fff;font-weight:900;text-decoration:none;">開啟緯宸安麗日記</a>'
      );
    } catch (err) {
      setMsg('❌ ' + ((err && err.message) || String(err)), true);
      setActions(
        '<button type="button" onclick="localStorage.removeItem(\'' + TOKEN_KEY + '\');alert(\'已清除舊金鑰，下次點書籤可重新貼上。\')" style="border:none;padding:8px 14px;border-radius:999px;background:#EFE7DD;color:#4E5D4C;font-weight:800;cursor:pointer;">重設同步金鑰</button>'
      );
    } finally {
      window.__weichenLongSyncRunning = false;
    }
  }

  run();
})();
