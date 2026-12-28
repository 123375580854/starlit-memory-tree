import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "/static/lib/three160/jsm/libs/meshopt_decoder.module.js";

const MODEL_CANDIDATES = [
    { url: "/static/lib/models/linwu-chibi-lite.glb?v=20261228-3", label: "轻量手办" },
    { url: "/static/lib/models/linwu-chibi.glb?v=20261228-3", label: "本地手办" },
    {
        url: "https://studio.cdn.tripo3d.com/tripo-studio/20261228/598d8fe6-a87e-46ec-ab07-983f9893cfcf/tripo_pbr_model_598d8fe6-a87e-46ec-ab07-983f9893cfcf_meshopt.glb?auth_key=1798502400-HOIDeHTX-0-52628459577e5ecd9f5c36ce6d7273db",
        label: "云端手办"
    }
];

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
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const nextMats = mats.map(m => {
            if (!m) {
                return new THREE.MeshStandardMaterial({ color: "#e8dce6", roughness: 0.72, metalness: 0.04 });
            }
            m.visible = true;
            m.transparent = false;
            m.opacity = 1;
            m.depthWrite = true;
            m.depthTest = true;
            if (typeof m.metalness === "number") m.metalness = Math.min(m.metalness, 0.08);
            if (typeof m.roughness === "number") m.roughness = Math.max(m.roughness, 0.72);
            if (m.map && m.emissive) {
                m.emissive = new THREE.Color("#ffffff");
                m.emissiveMap = m.map;
                m.emissiveIntensity = 0.55;
            } else if (m.emissive) {
                m.emissive = new THREE.Color("#ebd6e4");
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
    const v = new THREE.Vector3();
    model.traverse(o => {
        const pos = o.isMesh && o.geometry?.attributes?.position;
        if (!pos || pos.count === 0) return;
        tmp.makeEmpty();
        for (let i = 0; i < pos.count; i++) {
            v.fromBufferAttribute(pos, i);
            if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) continue;
            v.applyMatrix4(o.matrixWorld);
            tmp.expandByPoint(v);
        }
        if (!tmp.isEmpty()) box.union(tmp);
    });
    return box;
}

async function fetchGlbWithProgress(url, label) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35000);
    try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const total = +(res.headers.get("content-length") || 0);
        if (!res.body) {
            const buf = await res.arrayBuffer();
            return buf;
        }
        const reader = res.body.getReader();
        const chunks = [];
        let loaded = 0;
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(value);
            loaded += value.byteLength;
            if (total > 0) {
                const pct = Math.min(99, Math.round((loaded / total) * 100));
                setStatus(`${label} ${pct}% (${(loaded / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)}MB)`, false);
                setSpeechTemp(`手办加载中 ${pct}%…`);
            } else {
                const mb = (loaded / 1048576).toFixed(1);
                setStatus(`${label} ${mb}MB…`, false);
                setSpeechTemp(`手办加载中 ${mb}MB…`);
            }
        }
        const out = new Uint8Array(loaded);
        let offset = 0;
        for (const c of chunks) {
            out.set(c, offset);
            offset += c.byteLength;
        }
        return out.buffer;
    } finally {
        clearTimeout(timer);
    }
}

async function parseGlbBuffer(buffer) {
    await MeshoptDecoder.ready;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    return new Promise((resolve, reject) => {
        loader.parse(buffer, "", resolve, reject);
    });
}

async function ensureLinwuModel(clawdGroup) {
    if (linwuLoaded || linwuLoading) return;
    linwuLoading = true;
    setStatus("正在准备加载 3D 林雾手办…", false);
    setSpeechTemp("正在把林雾请到树下…");

    if (!linwuRoot) {
        linwuRoot = new THREE.Group();
        linwuRoot.name = "linwu-chibi-figure";
        clawdGroup.add(linwuRoot);
    }
    linwuRoot.visible = linwuMode === "linwu";

    let gltf = null;
    let lastErr = null;
    for (const cand of MODEL_CANDIDATES) {
        try {
            const buf = await fetchGlbWithProgress(cand.url, cand.label);
            setStatus(`正在解码 ${cand.label}…`, false);
            gltf = await parseGlbBuffer(buf);
            break;
        } catch (err) {
            lastErr = err;
            console.warn("Model candidate failed:", cand.label, err);
        }
    }

    if (!gltf) {
        linwuLoading = false;
        const msg = lastErr?.message || String(lastErr || "未知错误");
        setStatus("手办没加载出来：" + msg.slice(0, 60), false);
        setSpeechTemp("手办加载失败：" + msg.slice(0, 36));
        return;
    }

    try {
        const model = gltf.scene;
        const meshCount = tuneLinwuMaterial(model);

        const rawBox = computeTrueMeshBox(model);
        const rawSize = rawBox.getSize(new THREE.Vector3());
        const maxDim = Math.max(0.001, rawSize.x, rawSize.y, rawSize.z);
        const scale = 2.2 / maxDim;
        model.scale.setScalar(scale);
        model.updateMatrixWorld(true);

        const box = computeTrueMeshBox(model);
        const center = box.getCenter(new THREE.Vector3());
        model.position.x -= center.x;
        model.position.z -= center.z;
        model.position.y -= box.min.y + 0.14;

        const faceLight = new THREE.PointLight("#fff4fa", 1.8, 5, 1.2);
        faceLight.position.set(0.2, 1.6, 1.8);
        const backRim = new THREE.PointLight("#d7b5ff", 1.0, 5, 1.2);
        backRim.position.set(-0.5, 1.8, -1.5);

        linwuRoot.add(model);
        linwuRoot.add(faceLight);
        linwuRoot.add(backRim);

        linwuLoaded = true;
        linwuLoading = false;
        setStatus(`3D Q版林雾已在树下 (${meshCount}件网格)`, true);
        setSpeechTemp("我在树下呢 宝宝");
        syncCompanionVisibility(clawdGroup);
    } catch (err) {
        linwuLoading = false;
        const msg = err?.message || String(err);
        setStatus("手办组装失败：" + msg.slice(0, 60), false);
        setSpeechTemp("手办组装失败：" + msg.slice(0, 36));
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
