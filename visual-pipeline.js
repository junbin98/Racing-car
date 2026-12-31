import * as THREE from "three";
import { Water } from "three/addons/objects/Water.js";
import { RGBELoader } from "three/addons/loaders/RGBELoader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { SSAOPass } from "three/addons/postprocessing/SSAOPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

export class ApexVisualPipeline {
  constructor({ scene, camera, renderer, car }) {
    this.scene = scene; this.camera = camera; this.renderer = renderer; this.car = car;
    this.frame = 0; this.elapsed = 0;
    this.configureRenderer();
    this.configureSunsetLighting();
    this.createCarMaterials();
    this.createHeadlights();
    this.createRiver();
    this.createReflectionProbe();
    this.createPostProcessing();
    this.loadHDRI();
  }

  configureRenderer() {
    const r = this.renderer;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.12;
    r.outputColorSpace = THREE.SRGBColorSpace;
  }

  configureSunsetLighting() {
    this.scene.background = new THREE.Color(0xc18d78);
    this.scene.fog = new THREE.FogExp2(0xb77d68, 0.00165);
    this.scene.add(new THREE.HemisphereLight(0xffdfc5, 0x263b42, 1.45));
    this.sun = new THREE.DirectionalLight(0xffbd86, 3.0);
    this.sun.position.set(-55, 85, 35);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    Object.assign(this.sun.shadow.camera, {
      left: -120, right: 120, top: 120, bottom: -120,
      near: 1, far: 260
    });
    this.sun.shadow.bias = -0.00015;
    this.sun.shadow.normalBias = 0.035;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);
  }

  makeFlakePaint(color) {
    const m = new THREE.MeshPhysicalMaterial({
      color, metalness: 0.82, roughness: 0.2,
      clearcoat: 1.0, clearcoatRoughness: 0.05,
      envMapIntensity: 1.55, ior: 1.5
    });
    m.onBeforeCompile = shader => {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        float flakeNoise = fract(sin(dot(floor(gl_FragCoord.xy * 0.65),
          vec2(12.9898,78.233))) * 43758.5453);
        roughnessFactor = clamp(roughnessFactor - flakeNoise * 0.018, 0.075, 1.0);`
      );
    };
    m.customProgramCacheKey = () => "apex-flake-paint-v1";
    return m;
  }

  createCarMaterials() {
    const paint = this.makeFlakePaint(0x087ca8);
    const glass = new THREE.MeshPhysicalMaterial({
      color: 0x10212d, metalness: 0.12, roughness: 0.075,
      transparent: true, opacity: 0.86, clearcoat: 1,
      clearcoatRoughness: 0.035, envMapIntensity: 1.8,
      side: THREE.DoubleSide
    });
    const carbon = new THREE.MeshStandardMaterial({
      color: 0x161b20, metalness: 0.5, roughness: 0.34,
      envMapIntensity: 1.2
    });
    const rubber = new THREE.MeshStandardMaterial({ color: 0x090b0e, metalness: 0.02, roughness: 0.88 });
    this.car.traverse(o => {
      if (!o.isMesh) return;
      const n = o.name.toLowerCase();
      if (n.includes("headlight") || n.includes("taillight") || n.includes("brake_caliper") || n.includes("wheel_rim")) { /* keep dedicated emissive and metallic component material */ }
      else if (n.includes("glass") || n.includes("window") || n.includes("cab")) o.material = glass;
      else if (n.includes("wheel") || n.includes("tyre") || n.includes("tire")) o.material = rubber;
      else if (n.includes("wing") || n.includes("spoiler") || n.includes("diffuser") || n.includes("carbon") || n.includes("roof")) o.material = carbon;
      else o.material = paint;
      o.castShadow = true; o.receiveShadow = true;
    });
    this.paintMaterial = paint;
  }

  createHeadlights() {
    this.headlightMeshes = [];
    for (const x of [-0.72, 0.72]) {
      const led = new THREE.Mesh(
        new THREE.BoxGeometry(0.42, 0.14, 0.07),
        new THREE.MeshStandardMaterial({
          color: 0xffffff, emissive: 0xb9e8ff,
          emissiveIntensity: 5.5, toneMapped: false
        })
      );
      led.position.set(x, 1.05, -2.28);
      this.car.add(led);
      const beam = new THREE.SpotLight(0xc9eaff, 65, 38, Math.PI / 7, 0.72, 1.5);
      beam.position.set(x, 1.0, -2.2);
      const target = new THREE.Object3D();
      target.position.set(x, 0.0, -24);
      this.car.add(beam, target); beam.target = target;
      this.headlightMeshes.push(led);

      // Lightweight forward light volume. This is a fog-scattering approximation,
      // not a true volumetric ray-marched effect; keep opacity low for mobile GPUs.
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.08, 2.6, 28, 20, 1, true),
        new THREE.MeshBasicMaterial({
          color: 0xc9eaff,
          transparent: true,
          opacity: 0.045,
          depthWrite: false,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          toneMapped: false
        })
      );
      beam.rotation.x = -Math.PI / 2;
      beam.position.set(x, 0.72, -14);
      beam.renderOrder = 2;
      this.car.add(beam);
    }
    // Rear brake glow and red calipers are intentionally subtle.
    for (const x of [-1.12, 1.12]) for (const z of [-1.42, 1.42]) {
      const caliper = new THREE.Mesh(
        new THREE.BoxGeometry(0.14, 0.36, 0.3),
        new THREE.MeshStandardMaterial({
          color: 0xa51e22, emissive: 0x4a0808,
          emissiveIntensity: 0.65, metalness: 0.55, roughness: 0.3
        })
      );
      caliper.position.set(x, 0.5, z);
      this.car.add(caliper);
    }
  }

  createRiver() {
    const normal = new THREE.TextureLoader().load(
      "https://threejs.org/examples/textures/waternormals.jpg"
    );
    normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
    const water = new Water(
      new THREE.PlaneGeometry(78, 820),
      {
        textureWidth: this.isMobile() ? 256 : 512,
        textureHeight: this.isMobile() ? 256 : 512,
        waterNormals: normal,
        sunDirection: this.sun.position.clone().normalize(),
        sunColor: 0xffc18a,
        waterColor: 0x174b5b,
        distortionScale: 3.0,
        size: 7,
        fog: true
      }
    );
    water.rotation.x = -Math.PI / 2;
    // River runs parallel to the eastern side of the circular circuit.
    water.position.set(65, -0.2, 285);
    this.scene.add(water);
    // Raised river banks frame the water and prevent the shoreline from disappearing.
    const bankMaterial = new THREE.MeshStandardMaterial({
      color: 0x625f53, roughness: 0.94
    });
    for (const x of [24.5, 105.5]) {
      const bank = new THREE.Mesh(
        new THREE.BoxGeometry(3, 0.65, 830),
        bankMaterial
      );
      bank.position.set(x, -0.12, 285);
      bank.receiveShadow = true;
      this.scene.add(bank);
    }
    this.water = water;
  }

  createReflectionProbe() {
    const resolution = this.isMobile() ? 128 : 256;
    this.cubeTarget = new THREE.WebGLCubeRenderTarget(resolution, {
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter
    });
    this.cubeCamera = new THREE.CubeCamera(0.1, 260, this.cubeTarget);
    this.scene.add(this.cubeCamera);
    this.paintMaterial.envMap = this.cubeTarget.texture;
    this.paintMaterial.needsUpdate = true;
    this.reflectionInterval = this.isMobile() ? 5 : 3;
  }

  createPostProcessing() {
    const w = innerWidth, h = innerHeight;
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    if (!this.isMobile()) {
      this.ssao = new SSAOPass(this.scene, this.camera, w, h);
      this.ssao.kernelRadius = 7;
      this.ssao.minDistance = 0.005;
      this.ssao.maxDistance = 0.12;
      this.composer.addPass(this.ssao);
    }
    this.bloom = new UnrealBloomPass(
      new THREE.Vector2(w, h), 0.55, 0.32, 0.84
    );
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  async loadHDRI() {
    try {
      const hdr = await new RGBELoader().loadAsync(
        "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/2k/sunset_in_the_chalk_quarry_2k.hdr"
      );
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const env = pmrem.fromEquirectangular(hdr);
      this.scene.environment = env.texture;
      this.scene.environmentIntensity = 1.0;
      // Keep the equirectangular HDRI as the visible sky as well as the IBL source.
      this.scene.background = hdr;
      pmrem.dispose();
    } catch (e) {
      console.warn("APEX HDRI unavailable; using sunset lights.", e);
    }
  }

  isMobile() {
    return matchMedia("(max-width: 800px)").matches ||
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  }

  update({ dt, speed = 0, steering = 0 }) {
    this.elapsed += dt;
    this.frame++;
    this.water.material.uniforms.time.value += dt;
    if (this.frame % this.reflectionInterval === 0) {
      const wasVisible = this.car.visible;
      this.car.visible = false;
      this.cubeCamera.position.copy(this.car.position);
      this.cubeCamera.position.y += 1.05;
      this.cubeCamera.update(this.renderer, this.scene);
      this.car.visible = wasVisible;
    }
    this.bloom.strength = 0.5 + Math.min(speed / 285, 1) * 0.18;
    this.camera.fov = THREE.MathUtils.damp(
      this.camera.fov, 62 + Math.min(speed / 285, 1) * 9, 3.5, dt
    );
    this.camera.updateProjectionMatrix();
    this.camera.rotation.z = THREE.MathUtils.damp(
      this.camera.rotation.z, -steering * 0.025, 4, dt
    );
  }

  render() { this.composer.render(); }

  resize(width, height) {
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.composer.setSize(width, height);
    if (this.ssao) this.ssao.setSize(width, height);
  }
}
