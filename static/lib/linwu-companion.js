import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "/static/lib/three160/jsm/libs/meshopt_decoder.module.js";

const MODEL_LOCAL_URL = "/static/lib/models/linwu-chibi.glb";
const MODEL_FALLBACK_URL = "https://studio.cdn.tripo3d.com/tripo-studio/20261228/598d8fe6-a87e-46ec-ab07-983f9893cfcf/tripo_pbr_model_598d8fe6-a87e-46ec-ab07-983f9893cfcf_meshopt.glb?auth_key=1798502400-HOIDeHTX-0-52628459577e5ecd9f5c36ce6d7273db";

const LINWU_LINES = [
    "我在树下呢 宝宝",
    "看哪颗记忆呢",
    "站过来看着我嘛",
    "手办还算圆滚滚吧",
    "怎么又戳我脑袋",
    "风有点凉 靠树近点"
];

let linwuMode = (() => {
    try {
        return localStorage.getItem("memoryTreeLinwuMode") || "linwu";
    } catch (e) {
        return "linwu";
    }
})();

let linwuRoot = null;
let linwuLoaded = false;
let linwuLoading = false;
let linwuLineIdx = 0;
let lastStatusText = "准备把 3D 林雾请到树下…";
let lastStatusReady = false;

function setStatus(text, ready = true) {
    lastStatusText = text;
    lastStatusReady = ready;
    const st = document.getElementById("clawdWardrobeStatus");
    if (!st) return;
    st.textContent = text;
    st.dataset.ready = ready ? "true" : "false";
}

function setSpeechTemp(text) {
    const sp = document.getElementById("clawdSpeech");
    if (!sp || sp.classList.contains("chatting")) return;
    sp.textContent = text;
    sp.classList.add("on");
}

function patchStaticTexts() {
    const toggle = document.getElementById("clawdOnBtn");
    if (toggle && !toggle.dataset.linwuBound) {
        toggle.dataset.linwuBound = "1";
        const fix = () => {
            if (toggle.textContent.includes("Clawd")) {
                toggle.textContent = toggle.textContent.replace(/Clawd/g, "林雾");
            }
        };
        fix();
        new MutationObserver(fix).observe(toggle, { childList: true, characterData: true, subtree: true });
    }
    const groupTitle = document.querySelector('.pg[data-group="clawd"] > summary');
    if (groupTitle) groupTitle.textContent = "树下林雾";

    document.querySelectorAll('.pg[data-group="clawd"] label').forEach(l => {
        for (const n of l.childNodes) {
            if (n.nodeType === 3 && n.textContent.includes("Clawd")) {
                n.textContent = n.textContent.replace(/Clawd/g, "林雾");
            }
        }
    });

    const resetBtn = document.getElementById("clawdOutfitReset");
    if (resetBtn) resetBtn.textContent = "回到树下默认位置";
}

function optimizeGpu() {
    if (window.__clawdBloom) {
        window.__clawdBloom.freeze = true;
        if (window.__clawdBloom.pass) window.__clawdBloom.pass.enabled = false;
    }
    const mobile = matchMedia("(max-width: 820px)").matches || navigator.maxTouchPoints > 1;
    if (mobile && window.__bloomPass) {
        window.__bloomPass.strength = Math.min(window.__bloomPass.strength || 0.38, 0.28);
    }
}

function tuneLinwuMaterial(model) {
    let meshCount = 0;
    model.traverse(o => {
        if (!o.isMesh) return;
        meshCount++;
        o.visible = true;
        o.frustumCulled = false;
        if (o.geometry) {
            o.geometry.computeBoundingBox();
            o.geometry.computeBoundingSphere();
        }
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const nextMats = mats.map(m => {
            if (!m) {
                return new THREE.MeshStandardMaterial({ color: "#d8ccd6", roughness: 0.7, metalness: 0 });
            }
            m.visible = true;
            m.side = THREE.DoubleSide;
            m.transparent = false;
            m.opacity = 1;
            m.depthWrite = true;
            m.depthTest = true;
            if (typeof m.metalness === "number") m.metalness = 0.05;
            if (typeof m.roughness === "number") m.roughness = 0.75;
            if (m.map) {
                m.emissive = new THREE.Color("#ffffff");
                m.emissiveMap = m.map;
                m.emissiveIntensity = 0.65;
            } else if (m.emissive) {
                m.emissive = new THREE.Color("#f0dce8");
                m.emissiveIntensity = 0.25;
            }
            m.needsUpdate = true;
            return m;
        });
        o.material = Array.isArray(o.material) ? nextMats : nextMats[0];
    });
    return meshCount;
}

function computeTrueMeshBox(model) {
    model.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const tmp = new THREE.Box3();
    let count = 0;
    model.traverse(o => {
        if (!o.isMesh || !o.geometry) return;
        const pos = o.geometry.attributes?.position;
        if (!pos || pos.count === 0) return;
        tmp.makeEmpty();
        const v = new THREE.Vector3();
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i);
            if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) continue;
            v.applyMatrix4(o.matrixWorld);
            tmp.expandByPoint(v);
        }
        if (!tmp.isEmpty()) {
            box.union(tmp);
            count++;
        }
    });
    return { box, count };
}

function loadLinwuGlb(url, label) {
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    loader.setCrossOrigin("anonymous");
    return new Promise((resolve, reject) => {
        loader.load(
            url,
            resolve,
            ev => {
                if (ev.total > 0) {
                    const pct = Math.min(99, Math.round((ev.loaded / ev.total) * 100));
                    const msg = `${label} ${pct}% (${(ev.loaded / 1048576).toFixed(1)}/${(ev.total / 1048576).toFixed(1)}MB)`;
                    setStatus(msg, false);
                    setSpeechTemp(`手办加载中 ${pct}%…`);
                } else if (ev.loaded > 0) {
                    const mb = (ev.loaded / 1048576).toFixed(1);
                    setStatus(`${label} 已下载 ${mb}MB…`, false);
                    setSpeechTemp(`手办加载中 ${mb}MB…`);
                }
            },
            reject
        );
    });
}

async function ensureLinwuModel(clawdGroup) {
    if (linwuLoaded || linwuLoading) return;
    linwuLoading = true;
    setStatus("正在把 3D 林雾手办请到树下…", false);
    setSpeechTemp("正在往树下搬手办…");

    if (!linwuRoot) {
        linwuRoot = new THREE.Group();
        linwuRoot.name = "linwu-chibi-figure";
        clawdGroup.add(linwuRoot);
    }
    linwuRoot.visible = linwuMode === "linwu";

    try {
        await MeshoptDecoder.ready;
        let gltf;
        try {
            gltf = await loadLinwuGlb(MODEL_LOCAL_URL, "本地手办加载中");
        } catch (localErr) {
            console.warn("Local glb failed, trying fallback", localErr);
            setStatus("本地加载异常，改走备用线路…", false);
            gltf = await loadLinwuGlb(MODEL_FALLBACK_URL, "备用手办加载中");
        }
        const model = gltf.scene;
        const meshCount = tuneLinwuMaterial(model);

        const { box: rawBox } = computeTrueMeshBox(model);
        const rawSize = rawBox.getSize(new THREE.Vector3());
        const maxDim = Math.max(0.001, rawSize.x, rawSize.y, rawSize.z);
        const scale = 2.0 / maxDim;
        model.scale.setScalar(scale);
        model.updateMatrixWorld(true);

        const { box } = computeTrueMeshBox(model);
        const center = box.getCenter(new THREE.Vector3());
        model.position.x -= center.x;
        model.position.z -= center.z;
        model.position.y -= box.min.y + 0.15;

        const faceLight = new THREE.PointLight("#fff2f8", 1.8, 5, 1.2);
        faceLight.position.set(0.2, 1.6, 1.8);
        const backRim = new THREE.PointLight("#d7b5ff", 1.0, 5, 1.2);
        backRim.position.set(-0.5, 1.8, -1.5);

        linwuRoot.add(model);
        linwuRoot.add(faceLight);
        linwuRoot.add(backRim);

        window.__linwuModelDbg = {
            meshCount,
            rawSize: [ +rawSize.x.toFixed(3), +rawSize.y.toFixed(3), +rawSize.z.toFixed(3) ],
            scale: +scale.toFixed(4),
            pos: [ +model.position.x.toFixed(2), +model.position.y.toFixed(2), +model.position.z.toFixed(2) ],
            groupWorld: linwuRoot.getWorldPosition(new THREE.Vector3())
        };

        linwuLoaded = true;
        linwuLoading = false;
        setStatus(`3D Q版林雾已在树下 (${meshCount}件网格, 原高${rawSize.y.toFixed(2)})`, true);
        setSpeechTemp("我在树下呢 宝宝");
        syncCompanionVisibility(clawdGroup);
    } catch (err) {
        linwuLoading = false;
        const msg = err?.message || String(err);
        console.warn("Linwu 3D figurine load failed", err);
        setStatus("手办加载失败：" + msg.slice(0, 60), false);
        setSpeechTemp("手办没加载出来：" + msg.slice(0, 40));
    }
}

function syncCompanionVisibility(clawdGroup) {
    if (!clawdGroup) return;
    const isLinwu = linwuMode === "linwu";
    for (const child of clawdGroup.children) {
        if (child === linwuRoot) {
            child.visible = isLinwu;
        } else {
            if (isLinwu) child.visible = false;
        }
    }
    if (!isLinwu && !clawdGroup.getObjectByName("clawd-outfits")?.visible) {
        const outfits = clawdGroup.getObjectByName("clawd-outfits");
        if (outfits) outfits.visible = true;
    }
    document.querySelectorAll("[data-clawd-outfit]").forEach(btn => {
        if (btn.dataset.clawdOutfit === "linwu") {
            btn.classList.toggle("on", isLinwu);
        } else if (isLinwu) {
            btn.classList.remove("on");
        }
    });
    const st = document.getElementById("clawdWardrobeStatus");
    if (isLinwu && st && st.textContent !== lastStatusText) {
        st.textContent = lastStatusText;
        st.dataset.ready = lastStatusReady ? "true" : "false";
    }
}

function bindOutfitButtons(clawdGroup) {
    const linwuBtn = document.querySelector('[data-clawd-outfit="linwu"]');
    if (linwuBtn) {
        linwuBtn.onclick = e => {
            e.stopImmediatePropagation();
            linwuMode = "linwu";
            try { localStorage.setItem("memoryTreeLinwuMode", "linwu"); } catch (err) {}
            const plainBtn = document.querySelector('[data-clawd-outfit="plain"]');
            if (plainBtn) plainBtn.click();
            linwuMode = "linwu";
            syncCompanionVisibility(clawdGroup);
            if (!linwuLoaded && !linwuLoading) ensureLinwuModel(clawdGroup);
            else setStatus(lastStatusText, lastStatusReady);
        };
    }

    document.querySelectorAll('[data-clawd-outfit]:not([data-clawd-outfit="linwu"])').forEach(btn => {
        btn.addEventListener("click", () => {
            linwuMode = "clawd";
            try { localStorage.setItem("memoryTreeLinwuMode", "clawd"); } catch (err) {}
            if (linwuRoot) linwuRoot.visible = false;
            clawdGroup.children.forEach(c => {
                if (c !== linwuRoot) c.visible = true;
            });
            if (btn.dataset.clawdOutfit === "plain") {
                const outfits = clawdGroup.getObjectByName("clawd-outfits");
                if (outfits) outfits.visible = true;
            }
            const lBtn = document.querySelector('[data-clawd-outfit="linwu"]');
            if (lBtn) lBtn.classList.remove("on");
        }, true);
    });
}

function bindLinwuSpeech() {
    const hotspot = document.getElementById("clawdHotspot");
    const speech = document.getElementById("clawdSpeech");
    if (!hotspot || !speech) return;
    hotspot.addEventListener("click", () => {
        if (linwuMode !== "linwu") return;
        if (!linwuLoaded) {
            speech.textContent = lastStatusText;
            return;
        }
        const visitorOn = document.body.classList.contains("visitor-mode");
        speech.textContent = visitorOn ? "林雾正在树下。" : LINWU_LINES[linwuLineIdx++ % LINWU_LINES.length];
    }, true);
}

function boot() {
    patchStaticTexts();
    optimizeGpu();

    const scene = window.__linwuScene;
    const clawdGroup = scene && scene.getObjectByName("tree-clawd");
    if (!clawdGroup) {
        setTimeout(boot, 160);
        return;
    }

    bindOutfitButtons(clawdGroup);
    bindLinwuSpeech();
    ensureLinwuModel(clawdGroup);
    syncCompanionVisibility(clawdGroup);

    const maintain = () => {
        requestAnimationFrame(maintain);
        optimizeGpu();
        if (linwuMode === "linwu") {
            syncCompanionVisibility(clawdGroup);
        }
    };
    requestAnimationFrame(maintain);
}

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
} else {
    boot();
}
