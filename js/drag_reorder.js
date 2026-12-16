/**
 * Long-press + drag-and-drop reorder helper for vertical lists and responsive grids.
 * Uses Touch Events (with passive:false touchmove lock once activated) + Mouse fallback
 * so iOS Safari, Android Chrome, and desktop browsers scroll normally on swipe
 * and lock smoothly into drag mode after pressing and holding.
 */
export function attachLongPressReorder({
  container,
  getScrollContainer,
  isEnabled = () => true,
  itemSelector,
  ignoreSelector = 'button, a, input, select, textarea',
  holdMs = 340,
  onStart,
  onCommit,
  onCancel
}) {
  if (!container) return () => {};

  let holdTimer = null;
  let trackingMode = null; // 'touch' | 'mouse' | null
  let activeTouchId = null;
  let itemEl = null;
  let ghostEl = null;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let offsetX = 0;
  let offsetY = 0;
  let itemWidth = 0;
  let itemHeight = 0;
  let startIndex = -1;
  let startScrollTop = 0;
  let lastSwapAt = 0;
  let autoScrollRaf = null;
  let suppressClickUntil = 0;

  function getItems() {
    return Array.from(container.querySelectorAll(`:scope > ${itemSelector}`));
  }

  function clearHoldTimer() {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
  }

  function stopAutoScroll() {
    if (autoScrollRaf) {
      cancelAnimationFrame(autoScrollRaf);
      autoScrollRaf = null;
    }
  }

  function removeGlobalListeners() {
    window.removeEventListener('touchmove', onTouchMove);
    window.removeEventListener('touchend', onTouchEnd);
    window.removeEventListener('touchcancel', onTouchCancel);
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
    const sc = getScrollContainer?.();
    if (sc) sc.removeEventListener('scroll', onContainerScroll);
  }

  function cleanupPending() {
    clearHoldTimer();
    stopAutoScroll();
    removeGlobalListeners();
    trackingMode = null;
    activeTouchId = null;
    itemEl = null;
    dragging = false;
  }

  function activateDrag() {
    holdTimer = null;
    if (!itemEl || !itemEl.isConnected || !isEnabled(itemEl)) {
      cleanupPending();
      return;
    }

    const items = getItems();
    startIndex = items.indexOf(itemEl);
    if (startIndex === -1 || items.length < 2) {
      cleanupPending();
      return;
    }

    dragging = true;
    suppressClickUntil = Date.now() + 600;
    lastSwapAt = Date.now();

    if (navigator.vibrate) {
      try {
        navigator.vibrate(25);
      } catch {}
    }

    try {
      window.getSelection()?.removeAllRanges?.();
    } catch {}

    const rect = itemEl.getBoundingClientRect();
    itemWidth = rect.width;
    itemHeight = rect.height;
    offsetX = lastX - rect.left;
    offsetY = lastY - rect.top;

    // Create floating ghost clone
    ghostEl = itemEl.cloneNode(true);
    ghostEl.classList.remove('reorder-picked');
    ghostEl.classList.add('drag-ghost');
    ghostEl.style.position = 'fixed';
    ghostEl.style.left = '0px';
    ghostEl.style.top = '0px';
    ghostEl.style.width = `${rect.width}px`;
    ghostEl.style.height = `${rect.height}px`;
    ghostEl.style.margin = '0';
    ghostEl.style.zIndex = '300';
    ghostEl.style.pointerEvents = 'none';
    ghostEl.style.transform = `translate3d(${lastX - offsetX}px, ${lastY - offsetY}px, 0) scale(1.03)`;
    document.body.appendChild(ghostEl);

    itemEl.classList.add('drag-placeholder');
    container.classList.add('drag-active');
    document.body.classList.add('drag-reordering');

    onStart?.(startIndex, itemEl);
    startAutoScrollLoop();
  }

  function updateGhostTransform(x, y) {
    if (!ghostEl) return;
    ghostEl.style.transform = `translate3d(${x - offsetX}px, ${y - offsetY}px, 0) scale(1.03)`;
  }

  function findTargetAndSwap(x, y) {
    if (!itemEl || !itemEl.isConnected) return;
    const now = Date.now();
    if (now - lastSwapAt < 55) return;

    const items = getItems();
    const fromIdx = items.indexOf(itemEl);
    if (fromIdx === -1) return;

    const isSingleColumnList = itemWidth > container.clientWidth * 0.6;

    // 1. Direct bounding-box hit test
    let targetEl = null;
    for (const el of items) {
      if (el === itemEl) continue;
      const r = el.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
        targetEl = el;
        break;
      }
    }

    // 2. Fallback when pointer is in grid gap or outside first/last item vertically
    if (!targetEl && items.length > 1) {
      let bestDist = Infinity;
      for (const el of items) {
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const dist = Math.hypot(x - cx, y - cy);
        if (dist < bestDist) {
          bestDist = dist;
          targetEl = el;
        }
      }
      if (targetEl === itemEl) targetEl = null;
    }

    if (!targetEl) return;
    const toIdx = items.indexOf(targetEl);
    if (toIdx === -1 || toIdx === fromIdx) return;

    const tr = targetEl.getBoundingClientRect();
    if (isSingleColumnList) {
      // Center-crossing guard prevents ping-pong when cards have different heights
      const midY = tr.top + tr.height * 0.5;
      if (toIdx > fromIdx && y < midY) return;
      if (toIdx < fromIdx && y > midY) return;
    }

    if (toIdx > fromIdx) {
      targetEl.after(itemEl);
    } else {
      targetEl.before(itemEl);
    }
    lastSwapAt = now;
  }

  function startAutoScrollLoop() {
    stopAutoScroll();
    const step = () => {
      if (!dragging) return;
      const sc = getScrollContainer?.();
      if (sc) {
        const sr = sc.getBoundingClientRect();
        const zone = 56;
        let delta = 0;
        if (lastY < sr.top + zone) {
          delta = -Math.max(3, Math.round(((sr.top + zone - lastY) / zone) * 14));
        } else if (lastY > sr.bottom - zone) {
          delta = Math.max(3, Math.round(((lastY - (sr.bottom - zone)) / zone) * 14));
        }
        if (delta !== 0) {
          const prev = sc.scrollTop;
          sc.scrollTop += delta;
          if (sc.scrollTop !== prev) {
            findTargetAndSwap(lastX, lastY);
          }
        }
      }
      autoScrollRaf = requestAnimationFrame(step);
    };
    autoScrollRaf = requestAnimationFrame(step);
  }

  function finishDrag(cancelled = false) {
    const wasDragging = dragging;
    const sourceEl = itemEl;
    const initialIdx = startIndex;

    clearHoldTimer();
    stopAutoScroll();
    removeGlobalListeners();

    if (ghostEl) {
      ghostEl.remove();
      ghostEl = null;
    }
    if (sourceEl) {
      sourceEl.classList.remove('drag-placeholder');
    }
    container.classList.remove('drag-active');
    document.body.classList.remove('drag-reordering');

    let endIdx = -1;
    if (wasDragging && sourceEl && sourceEl.isConnected) {
      endIdx = getItems().indexOf(sourceEl);
    }

    trackingMode = null;
    activeTouchId = null;
    itemEl = null;
    dragging = false;
    startIndex = -1;

    if (!wasDragging) return;

    suppressClickUntil = Date.now() + 450;
    if (!cancelled && endIdx !== -1 && endIdx !== initialIdx) {
      onCommit?.(initialIdx, endIdx);
    } else {
      onCancel?.(endIdx !== initialIdx);
    }
  }

  function onContainerScroll() {
    if (dragging) return;
    const sc = getScrollContainer?.();
    if (sc && Math.abs(sc.scrollTop - startScrollTop) > 4) {
      cleanupPending();
    }
  }

  function findTouchById(touchList, id) {
    for (let i = 0; i < touchList.length; i++) {
      if (touchList[i].identifier === id) return touchList[i];
    }
    return null;
  }

  function onTouchStart(e) {
    if (trackingMode) return;
    if (!e.touches || e.touches.length !== 1) return;
    if (ignoreSelector && e.target.closest(ignoreSelector)) return;
    const target = e.target.closest(itemSelector);
    if (!target || !container.contains(target) || !isEnabled(target)) return;

    const t = e.touches[0];
    trackingMode = 'touch';
    activeTouchId = t.identifier;
    itemEl = target;
    startX = t.clientX;
    startY = t.clientY;
    lastX = t.clientX;
    lastY = t.clientY;
    const sc = getScrollContainer?.();
    startScrollTop = sc ? sc.scrollTop : 0;

    if (sc) sc.addEventListener('scroll', onContainerScroll, { passive: true });
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchCancel, { passive: true });

    holdTimer = setTimeout(activateDrag, holdMs);
  }

  function onTouchMove(e) {
    if (trackingMode !== 'touch') return;
    if (e.touches.length > 1) {
      if (dragging) finishDrag(true);
      else cleanupPending();
      return;
    }
    const t = findTouchById(e.touches, activeTouchId);
    if (!t) return;

    lastX = t.clientX;
    lastY = t.clientY;

    if (!dragging) {
      if (Math.hypot(lastX - startX, lastY - startY) > 8) {
        cleanupPending();
      }
      return;
    }

    e.preventDefault();
    updateGhostTransform(lastX, lastY);
    findTargetAndSwap(lastX, lastY);
  }

  function onTouchEnd(e) {
    if (trackingMode !== 'touch') return;
    if (e.touches && findTouchById(e.touches, activeTouchId)) return;
    if (dragging) finishDrag(false);
    else cleanupPending();
  }

  function onTouchCancel() {
    if (trackingMode !== 'touch') return;
    if (dragging) finishDrag(true);
    else cleanupPending();
  }

  function onMouseDown(e) {
    if (trackingMode || e.button !== 0) return;
    if (ignoreSelector && e.target.closest(ignoreSelector)) return;
    const target = e.target.closest(itemSelector);
    if (!target || !container.contains(target) || !isEnabled(target)) return;

    trackingMode = 'mouse';
    itemEl = target;
    startX = e.clientX;
    startY = e.clientY;
    lastX = e.clientX;
    lastY = e.clientY;
    const sc = getScrollContainer?.();
    startScrollTop = sc ? sc.scrollTop : 0;

    if (sc) sc.addEventListener('scroll', onContainerScroll, { passive: true });
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);

    holdTimer = setTimeout(activateDrag, holdMs);
  }

  function onMouseMove(e) {
    if (trackingMode !== 'mouse') return;
    lastX = e.clientX;
    lastY = e.clientY;

    if (!dragging) {
      if (Math.hypot(lastX - startX, lastY - startY) > 8) {
        cleanupPending();
      }
      return;
    }

    e.preventDefault();
    updateGhostTransform(lastX, lastY);
    findTargetAndSwap(lastX, lastY);
  }

  function onMouseUp() {
    if (trackingMode !== 'mouse') return;
    if (dragging) finishDrag(false);
    else cleanupPending();
  }

  function onCaptureClick(e) {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  container.addEventListener('touchstart', onTouchStart, { passive: true });
  container.addEventListener('mousedown', onMouseDown);
  container.addEventListener('click', onCaptureClick, true);

  return () => {
    if (dragging) finishDrag(true);
    else cleanupPending();
    container.removeEventListener('touchstart', onTouchStart);
    container.removeEventListener('mousedown', onMouseDown);
    container.removeEventListener('click', onCaptureClick, true);
  };
}
