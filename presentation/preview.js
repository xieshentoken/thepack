/* Three.js schematic viewport. Packing math stays in pack-core.js. */
(function (root) {
  "use strict";

  var palette = root.Thepack.palette;

  function mount(panel, hooks) {
    hooks = hooks || {};
    var stage = panel.querySelector(".viewport-stage");
    var statusEl = panel.querySelector("#preview-status");
    var occEl = panel.querySelector("#preview-occ");
    var fineEl = panel.querySelector("#preview-fine");
    var missEl = panel.querySelector("#preview-miss");
    var pickEl = panel.querySelector("#preview-pick");
    var noteEl = panel.querySelector("#preview-note");
    var staleEl = panel.querySelector("#preview-stale");
    var renderer = null;
    var scene = null;
    var camera = null;
    var mesh = null;
    var matrixMesh = null;
    var wire = null;
    var clipPlane = null;
    var orbit = null;
    var token = 0;
    var worker = null;
    var particles = null;
    var meta = null;
    var colorMode = "band";
    var bandOn = [];
    var powderOn = [];
    var selectedBand = null;
    var picked = -1;
    var section = 1;
    var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var reveal = null;
    var raf = 0;
    var fileNote = "";
    var baseNote = noteEl.textContent;

    function say(text) {
      if (statusEl) statusEl.textContent = text;
      if (hooks.onStatus) hooks.onStatus(text);
    }

    function ensure() {
      if (renderer) return true;
      if (!root.THREE) {
        say("没有载入本地 three.js，三维示意不可用。");
        return false;
      }
      var THREE = root.THREE;
      try {
        renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false, preserveDrawingBuffer: true });
      } catch (err) {
        say("这个浏览器没有可用的 WebGL。曲线和配比仍然可用。");
        return false;
      }
      renderer.setClearColor(palette.paper, 1);
      renderer.localClippingEnabled = true;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      stage.appendChild(renderer.domElement);
      scene = new THREE.Scene();
      camera = new THREE.PerspectiveCamera(40, 1, 0.01, 1000);
      scene.add(new THREE.HemisphereLight(0xfff6e8, 0xcbb89a, 0.95));
      var key = new THREE.DirectionalLight(0xffffff, 0.9);
      key.position.set(1, -1.2, 1.6);
      scene.add(key);
      var fill = new THREE.DirectionalLight(0xffe2b8, 0.28);
      fill.position.set(-1, 0.8, 0.4);
      scene.add(fill);
      clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 1);
      orbit = attachOrbit(stage, camera, requestRender);
      var down = null;
      stage.addEventListener("pointerdown", function (ev) {
        down = { x: ev.clientX, y: ev.clientY, moved: false };
      });
      stage.addEventListener("pointermove", function (ev) {
        if (!down) return;
        if (Math.hypot(ev.clientX - down.x, ev.clientY - down.y) > 5) down.moved = true;
      });
      stage.addEventListener("click", function (ev) {
        if (down && down.moved) return;
        onClick(ev);
      });
      window.addEventListener("resize", resize);
      resize();
      return true;
    }

    function resize() {
      if (!renderer) return;
      var w = stage.clientWidth || 320;
      var h = stage.clientHeight || 320;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      requestRender();
    }

    function requestRender() {
      if (raf) return;
      raf = requestAnimationFrame(function () {
        raf = 0;
        paint();
      });
    }

    function paint() {
      if (!renderer) return;
      if (reveal) stepReveal();
      if (orbit) orbit.apply();
      renderer.render(scene, camera);
      if (reveal) requestRender();
    }

    function clearScene() {
      if (!scene) return;
      [mesh, matrixMesh, wire].forEach(function (obj) {
        if (!obj) return;
        scene.remove(obj);
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) obj.material.dispose();
        if (obj.dispose) obj.dispose();
      });
      mesh = matrixMesh = wire = null;
      particles = null;
    }

    function build(buffer, count, nextMeta) {
      if (!ensure()) return;
      var THREE = root.THREE;
      clearScene();
      meta = nextMeta;
      var L = meta.boxSize;
      particles = {
        count: count,
        data: new Float32Array(buffer),
        bandOn: bandOn,
        powderOn: powderOn
      };
      var box = new THREE.BoxGeometry(L, L, L);
      wire = new THREE.LineSegments(
        new THREE.EdgesGeometry(box),
        new THREE.LineBasicMaterial({ color: 0x1e4636 })
      );
      box.dispose();
      wire.position.set(L / 2, L / 2, L / 2);
      scene.add(wire);
      if (meta.undrawnFineFraction > 0.004) {
        var opacity = Math.max(0.05, Math.min(0.28, meta.undrawnFineFraction * 0.45));
        matrixMesh = new THREE.Mesh(
          new THREE.BoxGeometry(L * 0.995, L * 0.995, L * 0.995),
          new THREE.MeshLambertMaterial({
            color: 0x6d8f78,
            transparent: true,
            opacity: opacity,
            depthWrite: false,
            clippingPlanes: [clipPlane]
          })
        );
        matrixMesh.position.set(L / 2, L / 2, L / 2);
        scene.add(matrixMesh);
      }
      if (count > 0) {
        var geo = new THREE.SphereGeometry(1, 12, 9);
        var mat = new THREE.MeshLambertMaterial({ color: 0xffffff, clippingPlanes: [clipPlane] });
        mesh = new THREE.InstancedMesh(geo, mat, count);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        scene.add(mesh);
        applyScales(0);
        applyColors();
      }
      clipPlane.constant = L * section;
      orbit.frame(L);
      writeMeta();
      picked = -1;
      if (pickEl) pickEl.textContent = "点选一颗球可看直径和区间。";
      if (!count) say("没有放入球体。可降低截止粒径，或提高实例预算后再更新示意。");
      else requestRender();
    }

    function applyScales(threshold) {
      if (!mesh || !particles) return;
      var THREE = root.THREE;
      var dummy = new THREE.Object3D();
      var data = particles.data;
      var i;
      particles.visible = particles.visible || new Uint8Array(particles.count);
      var rMin = Infinity;
      var rMax = 0;
      for (i = 0; i < particles.count; i++) {
        var r = data[i * 6 + 3];
        if (r < rMin) rMin = r;
        if (r > rMax) rMax = r;
      }
      particles.rMin = rMin;
      particles.rMax = rMax;
      for (i = 0; i < particles.count; i++) {
        var o = i * 6;
        var radius = data[o + 3];
        var band = data[o + 4];
        var powder = data[o + 5];
        var hidden = (bandOn.length && bandOn[band] === false) || (powder >= 0 && powderOn.length && powderOn[powder] === false);
        if (threshold > 0 && radius < threshold) hidden = true;
        var s = hidden ? 0 : radius;
        particles.visible[i] = hidden ? 0 : 1;
        dummy.position.set(data[o], data[o + 1], data[o + 2]);
        dummy.scale.setScalar(s);
        dummy.rotation.set(0, 0, 0);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }

    function applyColors() {
      if (!mesh || !particles) return;
      var THREE = root.THREE;
      var color = new THREE.Color();
      var paper = new THREE.Color(palette.paper);
      var data = particles.data;
      var i;
      for (i = 0; i < particles.count; i++) {
        var band = data[i * 6 + 4];
        var powder = data[i * 6 + 5];
        var hex = colorMode === "powder" && powder >= 0 ? palette.powder(powder) : palette.band(band);
        color.set(hex);
        if (selectedBand != null && band !== selectedBand) color.lerp(paper, 0.72);
        if (i === picked) color.set("#f4e2b8");
        mesh.setColorAt(i, color);
      }
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      requestRender();
    }

    function startReveal() {
      if (!particles || !particles.count || reduced) {
        applyScales(0);
        requestRender();
        return;
      }
      reveal = { t0: performance.now(), dur: 1100 };
      requestRender();
    }

    function stepReveal() {
      var u = Math.min(1, (performance.now() - reveal.t0) / reveal.dur);
      var eased = u * u * (3 - 2 * u);
      var threshold = particles.rMax + (particles.rMin - particles.rMax) * eased;
      applyScales(eased >= 1 ? 0 : threshold);
      if (u >= 1) reveal = null;
    }

    function writeMeta() {
      if (!meta) return;
      var unit = hooks.unit ? hooks.unit() : "μm";
      if (occEl) occEl.textContent = "示意填充率 " + (meta.occupancy * 100).toFixed(1) + "%（所绘球体 / 容器，预算上限 " + Math.round(meta.fillRoom * 100) + "%，不是堆积密度）";
      if (fineEl) fineEl.textContent = "未绘制细粉 " + (meta.undrawnFineFraction * 100).toFixed(1) + "%（粒径 < " + formatSize(meta.cutoff) + " " + unit + (meta.cutoffAuto ? "，自动" : "") + "）";
      if (missEl) missEl.textContent = "未能放入 " + (meta.unplacedFraction * 100).toFixed(1) + "% · 超出预算未绘制 " + (meta.droppedByBudgetFraction * 100).toFixed(1) + "%";
      const rows = panel.querySelector('#preview-bin-audit');
      rows.replaceChildren(...meta.binAudit.map(bin => {
        const tr = document.createElement('tr');
        const sizes = bin.lo === bin.hi ? formatSize(bin.hi) : formatSize(bin.lo) + '–' + formatSize(bin.hi);
        for (const value of [sizes, ...[bin.expected, bin.planned, bin.placed].map(x => (x * 100).toFixed(2) + '%')]) {
          const td = document.createElement('td');
          td.textContent = value;
          tr.append(td);
        }
        return tr;
      }));
      if (noteEl) noteEl.textContent = [baseNote, ...meta.notes, fileNote].filter(Boolean).join(" ");
      var mode = meta.boundary === "rigid" ? "刚性容器" : "周期边界";
      say("已放入 " + meta.particleCount + " 颗 · " + mode + " · 边长 " + formatSize(meta.boxSize) + " " + unit);
    }

    function formatSize(n) {
      if (n >= 100) return n.toFixed(1);
      if (n >= 10) return n.toFixed(2);
      return n.toPrecision(3);
    }

    function runMain(job, my) {
      job = Object.assign({}, job, { budget: Math.min(job.budget, 1800), maxAttempts: Math.min(job.maxAttempts, 24) });
      fileNote = "此浏览器无法启动后台计算，已在主线程生成，实例上限为 1800。";
      noteEl.textContent = baseNote + " " + fileNote;
      var state = root.ThepackPack.prepare(job);
      function loop() {
        if (my !== token) return;
        if (!state.done) {
          root.ThepackPack.step(state, 220);
          say("主线程生成中 " + state.cursor + " / " + state.order.length);
          setTimeout(loop, 0);
          return;
        }
        var result = root.ThepackPack.finish(state);
        if (my !== token) return;
        build(result.buffer, result.count, result.meta);
      }
      loop();
    }

    function runWorker(job, my) {
      worker = root.ThepackPackWorker.createWorker();
      worker.worker.onmessage = function (event) {
        if (my !== token) return;
        var data = event.data || {};
        if (data.type === "progress") {
          say("正在放入粒子 " + data.cursor + " / " + data.total + "，已放下 " + data.placed);
        } else if (data.type === "done") {
          disposeWorker();
          build(data.buffer, data.count, data.meta);
        } else if (data.type === "error") {
          disposeWorker();
          say("未能生成示意：" + data.message);
        }
      };
      worker.worker.onerror = function (event) {
        if (my !== token) return;
        event.preventDefault();
        disposeWorker();
        runMain(job, my);
      };
      worker.worker.postMessage(job);
    }

    function disposeWorker() {
      if (worker) worker.dispose();
      worker = null;
    }

    function reset() {
      ++token;
      disposeWorker();
      reveal = null;
      meta = null;
      panel.querySelector("#preview-bin-audit").replaceChildren();
      fileNote = "";
      clearScene();
      [occEl, fineEl, missEl, pickEl].forEach(function (el) { el.textContent = ""; });
      noteEl.textContent = baseNote;
      say("更新示意以查看球体装填。");
      requestRender();
    }

    function generate(job) {
      reset();
      if (!ensure()) return;
      var my = token;
      say("正在生成示意堆积…");
      try {
        runWorker(job, my);
      } catch (err) {
        disposeWorker();
        runMain(job, my);
      }
    }

    function onClick(ev) {
      if (!mesh || !renderer) return;
      var THREE = root.THREE;
      var rect = renderer.domElement.getBoundingClientRect();
      var ndc = new THREE.Vector2(
        ((ev.clientX - rect.left) / rect.width) * 2 - 1,
        -((ev.clientY - rect.top) / rect.height) * 2 + 1
      );
      var ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, camera);
      var hits = ray.intersectObject(mesh);
      if (!hits.length || hits[0].instanceId == null) return;
      var id = hits[0].instanceId;
      if (particles.visible && particles.visible[id] === 0) return;
      picked = id;
      var data = particles.data;
      var info = {
        instanceId: id,
        bandIndex: data[id * 6 + 4],
        powderIndex: data[id * 6 + 5],
        diameter: data[id * 6 + 3] * 2
      };
      selectedBand = info.bandIndex;
      applyColors();
      if (hooks.onPick) hooks.onPick(info);
    }

    function setSelection(bandIndex, instanceId) {
      selectedBand = bandIndex;
      if (instanceId == null) picked = -1;
      else picked = instanceId;
      applyColors();
    }

    function setColorMode(mode) {
      colorMode = mode === "powder" ? "powder" : "band";
      applyColors();
    }

    function setVisibility(nextBand, nextPowder) {
      bandOn = nextBand || [];
      powderOn = nextPowder || [];
      if (!reveal) applyScales(0);
      requestRender();
    }

    function setSection(fraction) {
      section = Math.max(0, Math.min(1, fraction));
      if (meta && clipPlane) {
        clipPlane.constant = meta.boxSize * section;
        requestRender();
      }
    }

    function setStale(on) {
      if (staleEl) staleEl.hidden = !on;
      stage.classList.toggle("is-stale", !!on);
    }

    function toPNG() {
      if (!renderer || !meta) return null;
      paint();
      return renderer.domElement.toDataURL("image/png");
    }

    function hasScene() {
      return !!meta;
    }

    function getMeta() {
      return meta;
    }

    return {
      generate: generate,
      reset: reset,
      resize: resize,
      setSelection: setSelection,
      setColorMode: setColorMode,
      setVisibility: setVisibility,
      setSection: setSection,
      setStale: setStale,
      frame: function () { if (meta && orbit) orbit.frame(meta.boxSize); },
      reveal: startReveal,
      toPNG: toPNG,
      hasScene: hasScene,
      getMeta: getMeta,
      setPickText: function (text) { if (pickEl) pickEl.textContent = text; }
    };
  }

  function attachOrbit(dom, camera, requestRender) {
    var st = {
      theta: 0.72,
      phi: 1.02,
      radius: 10,
      target: new root.THREE.Vector3(),
      minR: 1,
      maxR: 100
    };
    var pointers = new Map();
    var pinch = null;

    function apply() {
      var sinP = Math.sin(st.phi);
      camera.position.set(
        st.target.x + st.radius * sinP * Math.cos(st.theta),
        st.target.y + st.radius * sinP * Math.sin(st.theta),
        st.target.z + st.radius * Math.cos(st.phi)
      );
      camera.up.set(0, 0, 1);
      camera.lookAt(st.target);
      requestRender();
    }

    function frame(L) {
      st.target.set(L / 2, L / 2, L / 2);
      st.radius = L * 1.55;
      st.minR = L * 0.3;
      st.maxR = L * 8;
      st.theta = 0.7;
      st.phi = 1.02;
      camera.near = Math.max(L / 400, 0.001);
      camera.far = L * 40;
      camera.updateProjectionMatrix();
      apply();
    }

    function pan(dx, dy) {
      var THREE = root.THREE;
      var offset = new THREE.Vector3().subVectors(camera.position, st.target);
      var forward = offset.clone().normalize();
      var worldUp = new THREE.Vector3(0, 0, 1);
      var right = new THREE.Vector3().crossVectors(forward, worldUp);
      if (right.lengthSq() < 1e-8) right.set(1, 0, 0);
      right.normalize();
      var up = new THREE.Vector3().crossVectors(right, forward).normalize();
      var dist = st.radius * 0.0015;
      st.target.addScaledVector(right, -dx * dist);
      st.target.addScaledVector(up, dy * dist);
    }

    dom.addEventListener("pointerdown", function (ev) {
      dom.setPointerCapture(ev.pointerId);
      pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      pinch = null;
    });
    dom.addEventListener("pointermove", function (ev) {
      if (!pointers.has(ev.pointerId)) return;
      var prev = pointers.get(ev.pointerId);
      var dx = ev.clientX - prev.x;
      var dy = ev.clientY - prev.y;
      prev.x = ev.clientX;
      prev.y = ev.clientY;
      if (pointers.size >= 2) {
        var pts = Array.from(pointers.values());
        var dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        var mx = (pts[0].x + pts[1].x) / 2;
        var my = (pts[0].y + pts[1].y) / 2;
        if (!pinch) pinch = { dist: dist, x: mx, y: my };
        else {
          if (pinch.dist > 0) st.radius = clamp(st.radius * (pinch.dist / dist), st.minR, st.maxR);
          pan(mx - pinch.x, my - pinch.y);
          pinch = { dist: dist, x: mx, y: my };
        }
        apply();
        return;
      }
      if (ev.shiftKey || ev.buttons === 2) pan(dx, dy);
      else {
        st.theta -= dx * 0.008;
        st.phi = clamp(st.phi - dy * 0.008, 0.12, Math.PI - 0.12);
      }
      apply();
    });
    function end(ev) {
      pointers.delete(ev.pointerId);
      if (pointers.size < 2) pinch = null;
    }
    dom.addEventListener("pointerup", end);
    dom.addEventListener("pointercancel", end);
    dom.addEventListener("wheel", function (ev) {
      ev.preventDefault();
      st.radius = clamp(st.radius * Math.exp(ev.deltaY * 0.0011), st.minR, st.maxR);
      apply();
    }, { passive: false });
    dom.addEventListener("contextmenu", function (ev) { ev.preventDefault(); });
    return { apply: apply, frame: frame };
  }

  function clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  root.ThepackPreview = { mount: mount };
})(typeof globalThis !== "undefined" ? globalThis : this);
