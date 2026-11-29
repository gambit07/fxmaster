const programPairs = new WeakMap();
const attributeDeclaration = /\battribute\s+(\w+)\s+(\w+)\s*;/g;

/** Use the same attribute locations as Pixi's alphabetical ES 1.00 layout. */
function modernProgram(legacy) {
  const clean = (source) =>
    source
      .replace(/^\s*#version\s+100\s*\n/, "")
      .replace(/^#define SHADER_NAME [^\n]*\n/m, "")
      .replace(
        /#ifdef\s+GL_OES_standard_derivatives\s*\n\s*#extension\s+GL_OES_standard_derivatives\s*:\s*enable\s*\n\s*#endif/g,
        "",
      );
  const vertex = clean(legacy.vertexSrc);
  const names = Array.from(vertex.matchAll(attributeDeclaration), (match) => match[2]).sort();
  const inputs = vertex.replace(
    attributeDeclaration,
    (_, type, name) => `layout(location = ${names.indexOf(name)}) in ${type} ${name};`,
  );
  const fragment = clean(legacy.fragmentSrc)
    .replace(/\bvarying\b/g, "in")
    .replace(/\btexture2D\b/g, "texture")
    .replace(/\bgl_FragColor\b/g, "fxmColor");
  return PIXI.Program.from(
    "#version 300 es\nprecision highp float;\n" + inputs.replace(/\bvarying\b/g, "out"),
    "#version 300 es\nlayout(location = 0) out mediump vec4 fxmColor;\n" + fragment,
  );
}

/** Filter base for FXMaster-owned shaders with a known vertex layout. */
export class FXMasterProgramFilter extends PIXI.Filter {
  constructor(...args) {
    super(...args);
    FXMasterProgramFilter.registerProgram(this.program);
  }

  /** Register an owned source or effect variant without compiling it. */
  static registerProgram(program) {
    if (!programPairs.has(program) && !program.vertexSrc.startsWith("#version 300")) {
      programPairs.set(program, { legacy: program, modern: null });
    }
    return program;
  }

  /** Select the dialect at submission, including after a variant or destination changes. */
  static selectProgram(shader, renderer) {
    const pair = programPairs.get(shader.program);
    if (!pair) return;
    let selected = pair.legacy;
    if (renderer.context?.webGLVersion === 2) {
      if (!pair.modern) {
        pair.modern = modernProgram(pair.legacy);
        programPairs.set(pair.modern, pair);
      }
      selected = pair.modern;
    }
    if (shader.program !== selected) shader.program = selected;
  }

  apply(filterSystem, input, output, clear, currentState) {
    FXMasterProgramFilter.selectProgram(this, filterSystem.renderer);
    return super.apply(filterSystem, input, output, clear, currentState);
  }
}
