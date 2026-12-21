// WebGL2 compositor for the HTML-in-Canvas renderer.
//
// Three layers become one image in a single shader pass: the paper, the ink,
// and the editable element itself (caret and selection; its text is
// transparent), which HTML-in-Canvas uploads with texElementSubImage2D.
// With effects on, the pass adds paper grain and fibres, lets the ink bleed
// along them, darkens its edges where it dries, and puts the caret and
// selection through the same paper so they look inked too.

const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D uPaper, uInk, uEl;
uniform vec2 uSize;      // canvas grid pixels
uniform float uDpr, uFx;
uniform vec4 uPen;       // bleed, tooth, dark edges, pencil (from the pen and the paper)
uniform float uMottle;   // how uneven the ink lies
uniform vec4 uSurf;      // paper grain, fibre, grain scale, flecks
uniform vec3 uInkColor;
in vec2 vUv;
out vec4 outColor;

float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; } return v; }

void main() {
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);       // textures are uploaded top-down
  vec2 px = uv * uSize / uDpr;               // CSS pixels, stable across zoom
  vec3 paper = texture(uPaper, uv).rgb;
  vec4 ink = texture(uInk, uv);              // premultiplied
  vec4 el = texture(uEl, uv);                // premultiplied
  vec3 col;
  // The paper looks the same with ink effects on or off.
  vec2 gp = px * uSurf.z;
  float grain = fbm(gp * 0.85);
  float fibre = fbm(vec2(gp.x * 0.12 + gp.y * 0.05, gp.y * 1.4 - gp.x * 0.2));
  paper *= 1.0 - 0.045 * uSurf.x * (grain - 0.5) - 0.03 * uSurf.y * (fibre - 0.5);
  // recycled paper: the odd dark fleck
  paper *= 1.0 - uSurf.w * 0.25 * smoothstep(0.93, 0.97, noise(px * 0.45 + 17.0));
  if (uFx < 0.5) {
    col = ink.rgb + paper * (1.0 - ink.a);
  } else {
    float uPencil = uPen.w;
    // bleed: average the ink around this point, wider along the fibres
    float r = (0.6 + (0.3 + 1.1 * fibre) * min(uPen.x, 2.5)) * uDpr;
    vec2 texel = 1.0 / uSize;
    float blur = 0.0;
    for (int k = 0; k < 12; k++) {
      float ang = float(k) * 0.5236 + fibre * 2.0;
      float rad = r * (0.6 + 0.4 * float(k & 1));
      vec4 sm = texture(uInk, uv + vec2(cos(ang), sin(ang)) * rad * texel);
      // only dark ink bleeds; white-out patches don't
      blur += sm.a * (1.0 - dot(sm.rgb / max(sm.a, 1e-3), vec3(0.299, 0.587, 0.114)));
    }
    blur /= 12.0;
    float a = ink.a;
    // ink never lies quite evenly: soft, low-frequency patches of more and less
    float mott = fbm(px * 0.22 + 31.0);
    vec3 raw = ink.a > 0.02 ? ink.rgb / ink.a : uInkColor;
    float darkInk = smoothstep(0.25, 0.55, 1.0 - dot(raw, vec3(0.299, 0.587, 0.114))); // not white-out
    a *= 1.0 - uMottle * 0.7 * darkInk * smoothstep(0.35, 0.75, mott) * (1.0 - uPencil * 0.5);
    float spread = smoothstep(0.04, 0.7, blur) * (0.3 + 0.45 * fibre) * min(uPen.x, 1.6);
    float alpha = max(a, spread * 0.5);
    float tooth = min(uPen.y, 0.9);                                             // dry tips skip over the grain
    alpha *= 1.0 - tooth * smoothstep(mix(0.58, 0.48, uPencil), 0.78, grain) * (1.0 - 0.6 * a * (1.0 - uPencil));
    vec3 inkCol = ink.a > 0.02 ? ink.rgb / ink.a : uInkColor;
    inkCol *= 1.0 + uMottle * 0.35 * darkInk * (fbm(px * 0.11 + 7.0) - 0.5);           // and its colour drifts a little
    float dark = 1.0 - dot(inkCol, vec3(0.299, 0.587, 0.114));
    float edge = clamp(a * dark - blur, 0.0, 1.0);
    inkCol *= 1.0 - uPen.z * edge;                                                // edges dry darker
    col = mix(paper, inkCol, clamp(alpha, 0.0, 1.0));
    // caret and selection soak into the paper a little too
    el.a *= 0.9 + 0.1 * grain;
    el.rgb *= 0.9 + 0.1 * grain;
  }
  col = el.rgb + col * (1.0 - el.a);
  outColor = vec4(col, 1.0);
}`;

export function createCompositor(canvas) {
  const gl = canvas.getContext('webgl2', { premultipliedAlpha: true, alpha: false, antialias: false, preserveDrawingBuffer: false });
  if (!gl || typeof gl.texElementSubImage2D !== 'function') return null;
  const sh = (type, src) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = (n) => gl.getUniformLocation(prog, n);
  const U = { paper: u('uPaper'), ink: u('uInk'), el: u('uEl'), size: u('uSize'), dpr: u('uDpr'), fx: u('uFx'), pen: u('uPen'), mottle: u('uMottle'), surf: u('uSurf'), inkColor: u('uInkColor') };
  const tex = [0, 1, 2].map((i) => {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  });
  gl.uniform1i(U.paper, 0);
  gl.uniform1i(U.ink, 1);
  gl.uniform1i(U.el, 2);

  return {
    gl,
    render({ paper, ink, element, fx, pen, surface, inkColor, dpr }) {
      const W = canvas.width, H = canvas.height;
      gl.viewport(0, 0, W, H);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.activeTexture(gl.TEXTURE0);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, paper);
      gl.activeTexture(gl.TEXTURE1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, ink);
      gl.activeTexture(gl.TEXTURE2);
      // a fresh, clear texture each frame, so last frame's caret doesn't linger
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, element);
      gl.uniform2f(U.size, W, H);
      gl.uniform1f(U.dpr, dpr);
      gl.uniform1f(U.fx, fx ? 1 : 0);
      gl.uniform4f(U.pen, pen.bleed * surface.bleed, pen.tooth * surface.tooth, pen.edge, pen.pencil ? 1 : 0);
      gl.uniform1f(U.mottle, pen.mottle || 0);
      gl.uniform4f(U.surf, surface.grain, surface.fibre, surface.scale, surface.flecks ? 1 : 0);
      const c = hexToRgb(inkColor);
      gl.uniform3f(U.inkColor, c[0], c[1], c[2]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },
  };
}

function hexToRgb(hex) {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex || '') || [0, '1d', '2b', '53'];
  return [1, 2, 3].map((i) => parseInt(m[i], 16) / 255);
}
