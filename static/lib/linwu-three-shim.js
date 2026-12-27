import * as THREE from "/static/lib/three160/three.module.js";

const origAdd = THREE.Scene.prototype.add;
THREE.Scene.prototype.add = function(...args) {
    if (this && this.isScene && !window.__linwuScene) {
        window.__linwuScene = this;
    }
    return origAdd.apply(this, args);
};

const origSetPixelRatio = THREE.WebGLRenderer.prototype.setPixelRatio;
THREE.WebGLRenderer.prototype.setPixelRatio = function(value) {
    const mobile = matchMedia("(max-width: 820px)").matches || navigator.maxTouchPoints > 1;
    const capped = mobile ? Math.min(value || 1, 1) : value;
    return origSetPixelRatio.call(this, capped);
};

export * from "/static/lib/three160/three.module.js";
