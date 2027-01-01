// A post-processing composer over a fake renderer: EffectComposer.addPass
// calls the inherited Pass.setSize, which declares no parameters (its own
// are named only in a comment), so the two size arguments are surplus and
// JavaScript evaluates them before the call and drops them. The composer's
// render then reaches FullScreenQuad.render through the pass array.
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";

const calls = [];
const renderer = {
  getPixelRatio: () => 1,
  getSize: (size) => {
    size.x = 320;
    size.y = 200;
    return size;
  },
  getRenderTarget: () => null,
  setRenderTarget: () => {
    calls.push("setRenderTarget");
  },
  clear: () => {},
  render: (object, camera) => {
    calls.push(`render ${object.isMesh === true} ${camera.isOrthographicCamera === true}`);
  },
  getContext: () => ({}),
  autoClearColor: true,
  autoClearDepth: true,
  autoClearStencil: true,
};

const composer = new EffectComposer(renderer);
composer.addPass(
  new ShaderPass({
    uniforms: { tDiffuse: { value: null } },
    vertexShader: "void main() {}",
    fragmentShader: "void main() {}",
  }),
);
composer.render(0.016);
console.log(calls.join(" | "), composer.passes.length);
