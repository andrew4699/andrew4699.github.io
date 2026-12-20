// The recipe is generated from this release's actual Unity shaders and is served
// only through the authenticated runtime. All failures leave Unity's linker intact.
function beginStartupShaderWarmup(url) {
  const ua = navigator.userAgent;
  if (!/(?:Chrome|Chromium|Edg)\//.test(ua) || /(?:Android|iPhone|iPad|Mobile)/.test(ua)
      || navigator.userAgentData?.mobile || navigator.hardwareConcurrency < 4
      || (navigator.deviceMemory && navigator.deviceMemory < 4)) return null;

  const abort = new AbortController();
  const stats = window.startupShaderPrewarm = { started: false, finished: false, reuse: { attempts: 0, matched: 0, missed: 0 } };
  let canvas, gl, extension, closed = false, contextRequested = false, restoreGetContext;
  let timeout, pollTimer;
  let sources = [];
  const shaders = new Map(), candidates = [];
  let actualSources = new WeakMap(), actualBindings = new WeakMap(), attempted = new WeakSet();

  const hook = {
    programCreated: false,
    source(shader, source) { if (shader) actualSources.set(shader, source); },
    bind(program, index, name) {
      if (!program) return;
      let bindings = actualBindings.get(program);
      if (!bindings) actualBindings.set(program, bindings = []);
      bindings.push([index, name]);
    },
    claim(context, original, recordError) {
      stats.reuse.attempts++;
      let candidate = null;
      try {
        if (closed || context !== gl || !original?.vs || !original.fs
            || context.currentProgram === original || attempted.has(original)) return null;
        attempted.add(original);
        const vertex = actualSources.get(original.vs), fragment = actualSources.get(original.fs);
        const bindings = actualBindings.get(original) ?? [];
        if (typeof vertex !== 'string' || typeof fragment !== 'string') return null;
        candidate = candidates.find(({ recipe, consumed, linked }) =>
          !consumed && linked === true && sources[recipe[0]][1] === vertex && sources[recipe[1]][1] === fragment
          && recipe[2].length === bindings.length
          && recipe[2].every(([index, name], i) => index === bindings[i][0] && name === bindings[i][1]));
        if (!candidate) return null;
        const priorError = gl.getError();
        if (priorError) { recordError(priorError); return null; }

        // Preserve the successful executable, but attach Unity's shader handles
        // so its program/shader bookkeeping remains correct after the handoff.
        const originalShaders = gl.getAttachedShaders(original);
        const warmedShaders = gl.getAttachedShaders(candidate.program);
        if (originalShaders?.length !== 2 || warmedShaders?.length !== 2
            || !originalShaders.includes(original.vs) || !originalShaders.includes(original.fs)) return null;
        candidate.consumed = true;
        for (const shader of warmedShaders) gl.detachShader(candidate.program, shader);
        for (const shader of originalShaders) gl.attachShader(candidate.program, shader);
        const attached = gl.getAttachedShaders(candidate.program);
        const error = gl.getError();
        if (error || attached?.length !== 2 || !originalShaders.every(shader => attached.includes(shader))
            || gl.getProgramParameter(candidate.program, gl.LINK_STATUS) !== true) return null;
        for (const field of ['name', 'maxUniformLength', 'maxAttributeLength', 'maxUniformBlockNameLength',
          'uniformIdCounter', 'vs', 'fs']) candidate.program[field] = original[field];
        if (gl.getError()) return null;

        // The framework updates GL.programs before using this executable. From now
        // on Unity owns it; cleanup must never delete an adopted program.
        attempted.add(candidate.program);
        candidate.adopted = true;
        try { gl.deleteProgram(original); } catch { }
        stats.reuse.matched++;
        return candidate.program;
      } catch {
        return null;
      } finally {
        if (!candidate?.adopted) stats.reuse.missed++;
      }
    },
  };
  globalThis.soccerStartupShaderWarmup = hook;

  function close(reason) {
    if (closed) return;
    closed = true;
    stats.cleanupReason = reason;
    abort.abort();
    restoreGetContext?.();
    clearTimeout(timeout);
    clearTimeout(pollTimer);
    if (globalThis.soccerStartupShaderWarmup === hook) delete globalThis.soccerStartupShaderWarmup;
    actualSources = new WeakMap();
    actualBindings = new WeakMap();
    attempted = new WeakSet();

    function dispose() {
      if (gl) {
        for (const candidate of candidates) if (!candidate.adopted) gl.deleteProgram(candidate.program);
        for (const shader of shaders.values()) gl.deleteShader(shader);
      }
      candidates.length = 0;
      shaders.clear();
      sources = [];
    }
    // Releasing unused programs can cost a frame, so do it outside menu paint.
    const safeDispose = () => { try { dispose(); } catch { } };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(safeDispose, { timeout: 1000 });
    else setTimeout(safeDispose, 0);
  }

  function checkLinks() {
    if (closed) return;
    let pending = false;
    for (const candidate of candidates) {
      if (candidate.linked !== undefined) continue;
      try {
        if (!gl.getProgramParameter(candidate.program, extension.COMPLETION_STATUS_KHR)) {
          pending = true;
          continue;
        }
        candidate.linked = gl.getProgramParameter(candidate.program, gl.LINK_STATUS) === true;
      } catch { candidate.linked = false; }
    }
    if (pending) pollTimer = setTimeout(checkLinks, 25);
    else {
      stats.finished = true;
      stats.successfulLinks = candidates.filter(candidate => candidate.linked).length;
    }
  }

  function submit(recipe) {
    if (closed) return;
    if (!canvas || contextRequested || hook.programCreated) { close('recipe-arrived-late'); return; }
    if (recipe.version !== 1 || !Array.isArray(recipe.sources) || !Array.isArray(recipe.profiles)
        || !Array.isArray(recipe.common) || !recipe.attributes) { close('invalid-recipe'); return; }

    // Unity will obtain this same canvas context using the captured attributes.
    // Restore its original getContext before creating it ourselves.
    restoreGetContext?.();
    gl = canvas.getContext('webgl2', recipe.attributes);
    const debug = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
    if (!renderer) { close('renderer-unavailable'); return; }
    const actual = gl.getContextAttributes();
    const exact = recipe.profiles.find(profile => profile.renderer === renderer);
    const compatible = exact ?? recipe.profiles.find(profile => Object.entries(profile.actualAttributes)
      .every(([key, value]) => actual?.[key] === value));
    if (!compatible || !Object.entries(compatible.actualAttributes).every(([key, value]) => actual?.[key] === value)) {
      close('context-attributes-mismatch');
      return;
    }
    if (!exact && !/^ANGLE \(/.test(renderer)) { close('unknown-renderer'); return; }
    extension = gl.getExtension('KHR_parallel_shader_compile');
    if (!extension) { close('parallel-shader-compilation-unavailable'); return; }

    stats.started = true;
    stats.renderer = renderer;
    stats.profile = exact ? 'exact' : 'common';
    sources = recipe.sources;
    const programs = exact ? exact.programs : recipe.common.slice(0, 8);
    const start = performance.now();
    for (const programRecipe of programs) {
      if (!exact && performance.now() - start > 12) break;
      const program = gl.createProgram();
      if (!program) continue;
      const candidate = { program, recipe: programRecipe };
      candidates.push(candidate);
      try {
        for (const id of programRecipe.slice(0, 2)) {
          let shader = shaders.get(id);
          if (!shader) {
            const [type, source] = sources[id];
            shader = gl.createShader(type);
            if (!shader) throw new Error('Shader creation failed');
            shaders.set(id, shader);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
          }
          gl.attachShader(program, shader);
        }
        for (const [index, name] of programRecipe[2]) gl.bindAttribLocation(program, index, name);
        gl.linkProgram(program);
      } catch {
        candidate.linked = false;
      }
    }
    gl.flush();
    // We own this fresh context until submit returns. Drain only our own
    // speculative errors before normal Unity work starts.
    if (gl.getError()) {
      while (gl.getError() && !gl.isContextLost()) { }
      close('shader-submission-error');
      return;
    }
    stats.submittedLinks = candidates.length;
    checkLinks();
  }

  timeout = setTimeout(() => close('timeout'), 120_000);
  fetch(url, { cache: 'no-store', signal: abort.signal }).then(response => {
    if (!response.ok) throw new Error('Shader recipe unavailable');
    return response.json();
  }).then(submit).catch(() => {
    if (!closed) close('recipe-unavailable');
  });

  return {
    attach(value) {
      canvas = value;
      // If the recipe hasn't arrived by the time Unity asks for a context,
      // let it create its normal context and skip speculative shader work.
      const getContext = canvas.getContext;
      const getContextDescriptor = Object.getOwnPropertyDescriptor(canvas, 'getContext');
      function trackContext(...args) {
        if (args[0] === 'webgl2') contextRequested = true;
        return getContext.apply(this, args);
      }
      canvas.getContext = trackContext;
      restoreGetContext = () => {
        if (canvas.getContext === trackContext) {
          if (getContextDescriptor) Object.defineProperty(canvas, 'getContext', getContextDescriptor);
          else delete canvas.getContext;
        }
      };
    },
    finish() { close('menu-ready'); },
    cancel() { close('cancelled'); },
  };
}
