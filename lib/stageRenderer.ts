/**
 * Hardware-accelerated transition & choreography renderer (WebGL 2 primary,
 * Canvas 2D fallback). Matches `orbRenderer.ts`'s exact perspective & bending
 * math so handoffs to/from the Orb, Ring, and Field are pixel-identical, while
 * adding soft gallery drop shadows and mipmap depth-of-field for distant pieces.
 */

const GRID = 16;
const DEPTH_RANGE = 6000;
const PLACEHOLDER = [235 / 255, 230 / 255, 223 / 255] as const;
const SHADOW_PAD = 24;
const SHADOW_OFFSET_Y = 6;

export type StagePiece = {
  workId: string;
  image?: HTMLImageElement;
  /** Column-major 4×4 view-space matrix (CSS px, viewport center = origin). */
  matrix: Float32Array;
  /** Piece width & height in local (unscaled) CSS px. */
  width: number;
  height: number;
  /** Curvature (1 / radius) in local CSS px (0 = flat). */
  curveX: number;
  curveY: number;
  /** Visual opacity (0..1). */
  opacity: number;
  /** Drop shadow & hairline strength (0..1). */
  shadow: number;
  /** Corner radius in local CSS px. */
  radius: number;
  /** Optical depth-of-field blur (0 = razor sharp, 1 = soft distant focus). */
  blur: number;
  /** Back-to-front painter sort key (larger draws later / in front). */
  sortDepth: number;
};

export type StageScene = {
  width: number;
  height: number;
  perspective: number;
  pieces: StagePiece[];
};

export type StageRenderer = {
  readonly ready: boolean;
  /** Cache a work's loaded image (uploads to GPU on first draw). */
  registerImage(workId: string, image: HTMLImageElement): void;
  /** Check how many works in `workIds` already have a decoded image ready. */
  readyCount(workIds: string[]): number;
  /** Draw one frame. Returns true if any piece is still waiting on image decode. */
  draw(scene: StageScene): boolean;
  /** Clear the canvas completely (used on handoff to the live gallery view). */
  clear(): void;
  dispose(): void;
};

const CARD_VERTEX = `#version 300 es
in vec2 a_grid;
uniform mat4 u_matrix;
uniform vec2 u_size;
uniform vec2 u_curve;
uniform vec2 u_canvas;
uniform float u_perspective;
out vec2 v_uv;

float along(float s, float k) { return abs(k) > 1e-7 ? sin(s * k) / k : s; }
float below(float s, float k) { return abs(k) > 1e-7 ? (cos(s * k) - 1.0) / k : 0.0; }

void main() {
  vec2 p = a_grid * u_size;
  float back = below(p.y, u_curve.y);
  float turn = p.x * u_curve.x;
  vec3 bent = vec3(
    along(p.x, u_curve.x) + back * sin(turn),
    along(p.y, u_curve.y),
    below(p.x, u_curve.x) + back * cos(turn)
  );
  vec4 view = u_matrix * vec4(bent, 1.0);
  float w = max(0.02, (u_perspective - view.z) / u_perspective);
  gl_Position = vec4(
    view.x * 2.0 / u_canvas.x,
    -view.y * 2.0 / u_canvas.y,
    -view.z / ${DEPTH_RANGE.toFixed(1)} * w,
    w
  );
  v_uv = a_grid + 0.5;
}`;

const CARD_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_image;
uniform bool u_loaded;
uniform vec3 u_placeholder;
uniform vec2 u_size;
uniform float u_opacity;
uniform float u_radius;
uniform float u_shadow;
uniform float u_blur;
out vec4 color;

void main() {
  vec4 texel;
  if (u_loaded) {
    texel = u_blur < 0.005
      ? texture(u_image, v_uv)
      : textureLod(u_image, v_uv, u_blur * 3.4);
  } else {
    texel = vec4(u_placeholder, 1.0);
  }

  vec2 px = (v_uv - 0.5) * u_size;
  vec2 halfSize = u_size * 0.5;
  float r = min(u_radius, min(halfSize.x, halfSize.y));
  vec2 q = abs(px) - (halfSize - r);
  float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;

  float feather = mix(0.65, max(2.2, min(u_size.x, u_size.y) * 0.16), u_blur);
  float mask = 1.0 - smoothstep(-feather, feather, dist);

  // Subtle 1px hairline border matching DOM gallery prints when crisp & flat.
  float hairline = smoothstep(-1.4, -0.25, dist) * (1.0 - smoothstep(-0.25, 0.5, dist));
  float borderMix = hairline * 0.055 * u_shadow * (1.0 - u_blur);
  vec3 ink = vec3(0.102, 0.098, 0.090);
  vec3 rgb = mix(texel.rgb, ink * texel.a, borderMix);

  color = vec4(rgb, texel.a) * (u_opacity * mask);
}`;

const SHADOW_VERTEX = `#version 300 es
in vec2 a_quad;
uniform mat4 u_matrix;
uniform vec2 u_cardSize;
uniform vec2 u_canvas;
uniform float u_perspective;
out vec2 v_local;

void main() {
  vec2 total = u_cardSize + vec2(${(SHADOW_PAD * 2).toFixed(1)});
  vec2 local = a_quad * total;
  vec3 pos = vec3(local.x, local.y + ${SHADOW_OFFSET_Y.toFixed(1)}, 0.0);
  vec4 view = u_matrix * vec4(pos, 1.0);
  float w = max(0.02, (u_perspective - view.z) / u_perspective);
  gl_Position = vec4(
    view.x * 2.0 / u_canvas.x,
    -view.y * 2.0 / u_canvas.y,
    -view.z / ${DEPTH_RANGE.toFixed(1)} * w,
    w
  );
  v_local = local;
}`;

const SHADOW_FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_local;
uniform vec2 u_cardSize;
uniform float u_radius;
uniform float u_opacity;
out vec4 color;

void main() {
  vec2 halfSize = u_cardSize * 0.5;
  float r = min(u_radius, min(halfSize.x, halfSize.y));
  vec2 q = abs(v_local) - (halfSize - r);
  float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
  float soft = 1.0 - smoothstep(-5.0, ${(SHADOW_PAD - 2).toFixed(1)}, dist);
  float alpha = soft * soft * 0.145 * u_opacity;
  vec3 ink = vec3(0.102, 0.098, 0.090);
  color = vec4(ink * alpha, alpha);
}`;

type Gpu = {
  gl: WebGL2RenderingContext;
  cardProgram: WebGLProgram;
  cardVao: WebGLVertexArrayObject;
  cardIndexCount: number;
  cardUniforms: Record<string, WebGLUniformLocation | null>;
  shadowProgram: WebGLProgram;
  shadowVao: WebGLVertexArrayObject;
  shadowUniforms: Record<string, WebGLUniformLocation | null>;
  anisotropy: { pname: number; level: number } | null;
  textures: Map<string, WebGLTexture>;
  uploadedSrc: Map<string, string>;
};

export function createStageRenderer(canvas: HTMLCanvasElement): StageRenderer {
  const images = new Map<string, HTMLImageElement>();
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    antialias: true,
    premultipliedAlpha: true,
  });
  if (gl) {
    const gpu = setUpWebGL(gl);
    if (gpu) return createWebGLRenderer(canvas, gl, gpu, images);
  }
  return createCanvas2DRenderer(canvas, images);
}

function createWebGLRenderer(
  canvas: HTMLCanvasElement,
  gl: WebGL2RenderingContext,
  initialGpu: Gpu,
  images: Map<string, HTMLImageElement>,
): StageRenderer {
  let gpu: Gpu | null = initialGpu;

  const onLost = (event: Event) => {
    event.preventDefault();
    gpu = null;
  };
  const onRestored = () => {
    gpu = setUpWebGL(gl);
  };
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestored);

  return {
    get ready() {
      return gpu !== null;
    },
    registerImage(workId, image) {
      const existing = images.get(workId);
      if (existing === image) return;
      // Prefer an already-decoded image over an unloaded one.
      if (existing && existing.complete && existing.naturalWidth > 0) {
        if (!image.complete || image.naturalWidth === 0) return;
      }
      images.set(workId, image);
    },
    readyCount(workIds) {
      let count = 0;
      for (const id of workIds) {
        if (gpu?.textures.has(id)) {
          count += 1;
          continue;
        }
        const img = images.get(id);
        if (img && img.complete && img.naturalWidth > 0) count += 1;
      }
      return count;
    },
    draw(scene) {
      if (!gpu) return false;
      return drawWebGL(gpu, canvas, scene, images);
    },
    clear() {
      if (!gpu) return;
      const { gl: ctx } = gpu;
      ctx.viewport(0, 0, canvas.width, canvas.height);
      ctx.clearColor(0, 0, 0, 0);
      ctx.clear(ctx.COLOR_BUFFER_BIT);
    },
    dispose() {
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      if (!gpu) return;
      for (const tex of gpu.textures.values()) gl.deleteTexture(tex);
      gl.deleteProgram(gpu.cardProgram);
      gl.deleteVertexArray(gpu.cardVao);
      gl.deleteProgram(gpu.shadowProgram);
      gl.deleteVertexArray(gpu.shadowVao);
      gpu = null;
    },
  };
}

function setUpWebGL(gl: WebGL2RenderingContext): Gpu | null {
  const cardProgram = link(gl, CARD_VERTEX, CARD_FRAGMENT);
  const shadowProgram = link(gl, SHADOW_VERTEX, SHADOW_FRAGMENT);
  const cardVao = gl.createVertexArray();
  const shadowVao = gl.createVertexArray();
  if (!cardProgram || !shadowProgram || !cardVao || !shadowVao) return null;

  // 16×16 subdivided grid for smooth flat or curved pieces.
  const vertices: number[] = [];
  for (let row = 0; row <= GRID; row += 1) {
    for (let col = 0; col <= GRID; col += 1) {
      vertices.push(col / GRID - 0.5, row / GRID - 0.5);
    }
  }
  const indices: number[] = [];
  for (let row = 0; row < GRID; row += 1) {
    for (let col = 0; col < GRID; col += 1) {
      const a = row * (GRID + 1) + col;
      const b = a + GRID + 1;
      indices.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }

  gl.bindVertexArray(cardVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(vertices), gl.STATIC_DRAW);
  const gridLoc = gl.getAttribLocation(cardProgram, "a_grid");
  gl.enableVertexAttribArray(gridLoc);
  gl.vertexAttribPointer(gridLoc, 2, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

  // Simple 4-vertex quad for soft drop shadows.
  gl.bindVertexArray(shadowVao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]),
    gl.STATIC_DRAW,
  );
  const quadLoc = gl.getAttribLocation(shadowProgram, "a_quad");
  gl.enableVertexAttribArray(quadLoc);
  gl.vertexAttribPointer(quadLoc, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  const cardUniforms = Object.fromEntries(
    [
      "u_matrix",
      "u_size",
      "u_curve",
      "u_canvas",
      "u_perspective",
      "u_image",
      "u_loaded",
      "u_placeholder",
      "u_opacity",
      "u_radius",
      "u_shadow",
      "u_blur",
    ].map((name) => [name, gl.getUniformLocation(cardProgram, name)]),
  );

  const shadowUniforms = Object.fromEntries(
    ["u_matrix", "u_cardSize", "u_canvas", "u_perspective", "u_radius", "u_opacity"].map(
      (name) => [name, gl.getUniformLocation(shadowProgram, name)],
    ),
  );

  const anisotropic = gl.getExtension("EXT_texture_filter_anisotropic");
  const anisotropy = anisotropic
    ? {
        pname: anisotropic.TEXTURE_MAX_ANISOTROPY_EXT,
        level: Math.min(8, gl.getParameter(anisotropic.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number),
      }
    : null;

  return {
    gl,
    cardProgram,
    cardVao,
    cardIndexCount: indices.length,
    cardUniforms,
    shadowProgram,
    shadowVao,
    shadowUniforms,
    anisotropy,
    textures: new Map(),
    uploadedSrc: new Map(),
  };
}

function link(gl: WebGL2RenderingContext, vertex: string, fragment: string): WebGLProgram | null {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error(gl.getShaderInfoLog(shader));
      return null;
    }
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.error(gl.getProgramInfoLog(program));
    return null;
  }
  return program;
}

function textureFor(
  gpu: Gpu,
  workId: string,
  preferred: HTMLImageElement | undefined,
  images: Map<string, HTMLImageElement>,
): WebGLTexture | null {
  const image =
    preferred && preferred.complete && preferred.naturalWidth > 0
      ? preferred
      : images.get(workId);
  const cached = gpu.textures.get(workId);
  if (!image || !image.complete || image.naturalWidth === 0) return cached ?? null;

  const src = image.currentSrc || image.src;
  if (cached && gpu.uploadedSrc.get(workId) === src) return cached;

  const { gl } = gpu;
  const texture = cached ?? gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  if (gpu.anisotropy) {
    gl.texParameterf(gl.TEXTURE_2D, gpu.anisotropy.pname, gpu.anisotropy.level);
  }
  gpu.textures.set(workId, texture);
  gpu.uploadedSrc.set(workId, src);
  return texture;
}

function drawWebGL(
  gpu: Gpu,
  canvas: HTMLCanvasElement,
  scene: StageScene,
  images: Map<string, HTMLImageElement>,
): boolean {
  const { gl, cardUniforms, shadowUniforms } = gpu;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.max(1, Math.round(scene.width * dpr));
  const height = Math.max(1, Math.round(scene.height * dpr));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  gl.viewport(0, 0, width, height);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  const visible = scene.pieces
    .filter((piece) => piece.opacity > 0.002 && piece.width > 0.5 && piece.height > 0.5)
    .sort((a, b) => a.sortDepth - b.sortDepth);

  let waiting = false;
  let activeProgram: "none" | "shadow" | "card" = "none";

  const bindShadowProgram = () => {
    if (activeProgram === "shadow") return;
    activeProgram = "shadow";
    gl.useProgram(gpu.shadowProgram);
    gl.bindVertexArray(gpu.shadowVao);
    gl.uniform2f(shadowUniforms.u_canvas!, scene.width, scene.height);
    gl.uniform1f(shadowUniforms.u_perspective!, scene.perspective);
  };

  const bindCardProgram = () => {
    if (activeProgram === "card") return;
    activeProgram = "card";
    gl.useProgram(gpu.cardProgram);
    gl.bindVertexArray(gpu.cardVao);
    gl.uniform2f(cardUniforms.u_canvas!, scene.width, scene.height);
    gl.uniform1f(cardUniforms.u_perspective!, scene.perspective);
    gl.uniform3f(cardUniforms.u_placeholder!, ...PLACEHOLDER);
    gl.uniform1i(cardUniforms.u_image!, 0);
    gl.activeTexture(gl.TEXTURE0);
  };

  for (const piece of visible) {
    const shadowAlpha = piece.shadow * piece.opacity * (1 - piece.blur);
    if (shadowAlpha > 0.015) {
      bindShadowProgram();
      gl.uniformMatrix4fv(shadowUniforms.u_matrix!, false, piece.matrix);
      gl.uniform2f(shadowUniforms.u_cardSize!, piece.width, piece.height);
      gl.uniform1f(shadowUniforms.u_radius!, piece.radius);
      gl.uniform1f(shadowUniforms.u_opacity!, shadowAlpha);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    bindCardProgram();
    const texture = textureFor(gpu, piece.workId, piece.image, images);
    if (!texture) waiting = true;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(cardUniforms.u_loaded!, texture ? 1 : 0);
    gl.uniformMatrix4fv(cardUniforms.u_matrix!, false, piece.matrix);
    gl.uniform2f(cardUniforms.u_size!, piece.width, piece.height);
    gl.uniform2f(cardUniforms.u_curve!, piece.curveX, piece.curveY);
    gl.uniform1f(cardUniforms.u_opacity!, piece.opacity);
    gl.uniform1f(cardUniforms.u_radius!, piece.radius);
    gl.uniform1f(cardUniforms.u_shadow!, piece.shadow);
    gl.uniform1f(cardUniforms.u_blur!, piece.blur);
    gl.drawElements(gl.TRIANGLES, gpu.cardIndexCount, gl.UNSIGNED_SHORT, 0);
  }

  gl.bindVertexArray(null);
  return waiting;
}

/** Graceful Canvas 2D fallback where WebGL 2 is unavailable. */
function createCanvas2DRenderer(
  canvas: HTMLCanvasElement,
  images: Map<string, HTMLImageElement>,
): StageRenderer {
  const ctx = canvas.getContext("2d");
  return {
    get ready() {
      return ctx !== null;
    },
    registerImage(workId, image) {
      const existing = images.get(workId);
      if (existing && existing.complete && existing.naturalWidth > 0) {
        if (!image.complete || image.naturalWidth === 0) return;
      }
      images.set(workId, image);
    },
    readyCount(workIds) {
      let count = 0;
      for (const id of workIds) {
        const img = images.get(id);
        if (img && img.complete && img.naturalWidth > 0) count += 1;
      }
      return count;
    },
    draw(scene) {
      if (!ctx) return false;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.round(scene.width * dpr));
      const height = Math.max(1, Math.round(scene.height * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, scene.width, scene.height);

      const visible = scene.pieces
        .filter((piece) => piece.opacity > 0.002 && piece.width > 0.5 && piece.height > 0.5)
        .sort((a, b) => a.sortDepth - b.sortDepth);

      let waiting = false;
      for (const piece of visible) {
        const vz = piece.matrix[14]!;
        const scale = scene.perspective / Math.max(40, scene.perspective - vz);
        const cx = scene.width / 2 + piece.matrix[12]! * scale;
        const cy = scene.height / 2 + piece.matrix[13]! * scale;
        const w = piece.width * scale;
        const h = piece.height * scale;
        const img =
          piece.image && piece.image.complete && piece.image.naturalWidth > 0
            ? piece.image
            : images.get(piece.workId);

        ctx.save();
        ctx.globalAlpha = piece.opacity;
        if (img && img.complete && img.naturalWidth > 0) {
          ctx.drawImage(img, cx - w / 2, cy - h / 2, w, h);
        } else {
          waiting = true;
          ctx.fillStyle = "#ebe6df";
          ctx.fillRect(cx - w / 2, cy - h / 2, w, h);
        }
        ctx.restore();
      }
      return waiting;
    },
    clear() {
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
    dispose() {},
  };
}
