import "./style.css";
import * as THREE from "three";
import { PointerLockControls } from "three/examples/jsm/controls/PointerLockControls.js";
import gsap from "gsap";
import grassTextureUrl from "../assets/grass-1.jpg";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) {
  throw new Error("App root not found");
}

app.innerHTML = `
  <div id="overlay">
    <h1>Blocky Vibes Arena</h1>
    <p>WASD to move, mouse to look, space to hop. Left click to fire pulses at the weirdos prowling the grid.</p>
    <button id="startButton" type="button">Enter The Vibe</button>
  </div>
  <div id="ui">
    <div id="stats">Threats neutralized: 0 | Enemies active: 0</div>
    <div id="status">Click “Enter the Vibe” to capture the mouse.</div>
  </div>
  <div id="crosshair"></div>
  <div id="damageFlash"></div>
  <div id="hud">
    <div class="panel" id="healthPanel">
      <div class="label">HEALTH</div>
      <div class="meter">
        <div id="healthFill"></div>
      </div>
      <div id="healthValue">100%</div>
    </div>
    <div class="panel" id="ammoPanel">
      <div class="label">AMMO</div>
      <div id="ammoValue">0 / 0</div>
    </div>
  </div>
`;

const overlay = document.querySelector<HTMLDivElement>("#overlay")!;
const startButton = document.querySelector<HTMLButtonElement>("#startButton")!;
const statsEl = document.querySelector<HTMLDivElement>("#stats")!;
const statusEl = document.querySelector<HTMLDivElement>("#status")!;
const healthFill = document.querySelector<HTMLDivElement>("#healthFill")!;
const healthValueEl = document.querySelector<HTMLSpanElement>("#healthValue")!;
const damageFlash = document.querySelector<HTMLDivElement>("#damageFlash")!;
const ammoValueEl = document.querySelector<HTMLSpanElement>("#ammoValue")!;

type SoundName = "shoot" | "empty" | "enemyShot" | "footstep";

type EnemyKind = "melee" | "ranged";

type Enemy = {
  group: THREE.Group;
  velocity: THREE.Vector3;
  health: number;
  parts: THREE.Mesh[];
  attackCooldown: number;
  lastAttack: number;
  kind: EnemyKind;
};

type Projectile = {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  damage: number;
  born: number;
  lifespan: number;
};

const audioSystem = {
  ctx: null as AudioContext | null,
  master: null as GainNode | null,
  musicTimer: 0 as number | null,
  init() {
    if (typeof window === "undefined" || !("AudioContext" in window)) return;
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.3;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx?.state === "suspended") {
      this.ctx.resume();
    }
    this.startMusic();
  },
  startMusic() {
    if (!this.ctx || this.musicTimer) return;
    const riff = [
      { note: 98, accent: true },
      { note: 82, accent: false },
      { note: 92, accent: true },
      { note: 78, accent: false },
    ];
    const chug = [0, 7, 10];
    let step = 0;
    this.musicTimer = window.setInterval(() => {
      if (!this.ctx) return;
      const slice = riff[step % riff.length];
      const baseFreq = slice.note;
      chug.forEach((offset, index) => {
        const freq = baseFreq * 2 ** (offset / 12);
        playTone(freq, 0.18, index === 0 ? "sawtooth" : "square", 0.2 - index * 0.05, 0.005, 0.12);
      });
      playTone(baseFreq * 0.5, 0.2, "square", slice.accent ? 0.35 : 0.25, 0.01, 0.15);
      if (step % 2 === 0) {
        playTone(48, 0.08, "triangle", 0.18, 0.001, 0.05);
        playTone(60, 0.05, "square", 0.12, 0.001, 0.04);
      }
      step += 1;
    }, 260);
  },
};

function playTone(
  frequency: number,
  duration = 0.2,
  type: OscillatorType = "sine",
  gainValue = 0.2,
  attack = 0.01,
  decay = 0.1,
) {
  if (!audioSystem.ctx || !audioSystem.master) return;
  const ctx = audioSystem.ctx;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.value = frequency;
  gain.gain.value = gainValue;
  osc.connect(gain).connect(audioSystem.master);

  const now = ctx.currentTime;
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(gainValue, now + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration + decay);
  osc.start(now);
  osc.stop(now + duration + decay);
}

function playSound(name: SoundName) {
  switch (name) {
    case "shoot":
      playTone(420 + Math.random() * 40, 0.12, "sawtooth", 0.2);
      playTone(180 + Math.random() * 30, 0.2, "square", 0.12);
      break;
    case "empty":
      playTone(90, 0.25, "triangle", 0.2);
      playTone(260, 0.1, "square", 0.12);
      break;
    case "enemyShot":
      playTone(640, 0.12, "triangle", 0.18);
      playTone(900, 0.08, "sawtooth", 0.08);
      break;
    case "footstep":
      playTone(80 + Math.random() * 20, 0.15, "sine", 0.2);
      break;
    default:
      break;
  }
}

const setStatus = (message: string) => {
  statusEl.textContent = message;
};

let defeated = 0;
const MAX_HEALTH = 100;
let health = MAX_HEALTH;
let alive = true;
let needsRespawn = false;
const REGEN_RATE = 5;
const REGEN_DELAY_MS = 2500;
const MAX_AMMO = 30;
const PICKUP_AMMO = 8;
let ammo = Math.floor(MAX_AMMO * 0.6);
const ammoPickups: THREE.Mesh[] = [];
const projectileGeometry = new THREE.SphereGeometry(0.14, 8, 8);
const projectileMaterial = new THREE.MeshBasicMaterial({
  color: 0xf97316,
  transparent: true,
  opacity: 0.9,
});

const updateHealthUI = () => {
  const pct = health / MAX_HEALTH;
  healthFill.style.width = `${Math.max(0, Math.min(1, pct)) * 100}%`;
  healthValueEl.textContent = `${Math.round(pct * 100)}%`;
};

const updateAmmoUI = () => {
  ammoValueEl.textContent = `${ammo} / ${MAX_AMMO}`;
};

const flashDamage = () => {
  gsap.fromTo(
    damageFlash,
    { opacity: 0.45 },
    { opacity: 0, duration: 0.5, ease: "power2.out" },
  );
};

const solidBlocks: THREE.Mesh[] = [];
const walkableSurfaces: THREE.Object3D[] = [];
const enemies: Enemy[] = [];
const enemyHitParts: THREE.Mesh[] = [];
const enemyProjectiles: Projectile[] = [];

const updateStats = () => {
  statsEl.textContent = `Threats neutralized: ${defeated} | Enemies active: ${enemies.length}`;
};

const PLAYER_HEIGHT = 1.6;
const PLAYER_RADIUS = 0.6;
const ENEMY_HEIGHT = 3.2;
const ENEMY_RADIUS = 0.7;
const arenaSize = 220;
const arenaHalf = arenaSize / 2;
const SAFE_SPAWN_RADIUS = 16;
const hillCenters = Array.from({ length: 8 }).map(() => ({
  x: (Math.random() - 0.5) * (arenaHalf - 30) * 2,
  z: (Math.random() - 0.5) * (arenaHalf - 30) * 2,
  radius: 18 + Math.random() * 12,
  height: 2.2 + Math.random() * 1.2,
}));
const clouds: THREE.Mesh[] = [];
const shotVfx: ShotTracer[] = [];
const houses: THREE.Group[] = [];
const muzzleWorld = new THREE.Vector3();
let lastDamageAt = performance.now();

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a1935);
scene.fog = new THREE.FogExp2(0x102548, 0.028);

const camera = new THREE.PerspectiveCamera(
  75,
  window.innerWidth / window.innerHeight,
  0.1,
  500,
);
camera.position.y = PLAYER_HEIGHT;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.outputColorSpace = THREE.SRGBColorSpace;
app.prepend(renderer.domElement);

const textureLoader = new THREE.TextureLoader();
const grassTexture = textureLoader.load(grassTextureUrl);
grassTexture.wrapS = grassTexture.wrapT = THREE.RepeatWrapping;
grassTexture.repeat.set(45, 45);
grassTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();

const controls = new PointerLockControls(camera, renderer.domElement);
const player = controls.object;
scene.add(player);

const weaponGroup = new THREE.Group();
const weaponBasePosition = new THREE.Vector3(0.55, -0.45, -0.9);
weaponGroup.position.copy(weaponBasePosition);

const weaponMaterial = new THREE.MeshStandardMaterial({
  color: 0x94a3b8,
  metalness: 0.8,
  roughness: 0.3,
});
const weaponBody = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.25, 1.0), weaponMaterial);
weaponBody.position.set(0, 0, -0.2);
const weaponGrip = new THREE.Mesh(
  new THREE.BoxGeometry(0.15, 0.4, 0.3),
  weaponMaterial.clone(),
);
weaponGrip.position.set(-0.15, -0.2, -0.15);
weaponGrip.rotation.z = 0.25;

const weaponBarrel = new THREE.Mesh(
  new THREE.CylinderGeometry(0.08, 0.08, 0.6, 12),
  new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    metalness: 0.9,
    roughness: 0.2,
  }),
);
weaponBarrel.rotation.x = Math.PI / 2;
weaponBarrel.position.set(0.1, 0.02, -0.8);

const muzzleFlash = new THREE.Mesh(
  new THREE.SphereGeometry(0.1, 8, 8),
  new THREE.MeshBasicMaterial({ color: 0xfff6a4, transparent: true, opacity: 0 }),
);
weaponBarrel.add(muzzleFlash);

weaponGroup.add(weaponBody, weaponGrip, weaponBarrel);
camera.add(weaponGroup);

startButton.addEventListener("click", () => {
  if (needsRespawn) {
    respawnPlayer();
  }
  audioSystem.init();
  controls.lock();
});

renderer.domElement.addEventListener("click", () => {
  if (!controls.isLocked && overlay.classList.contains("hidden")) {
    controls.lock();
  }
});

controls.addEventListener("lock", () => {
  overlay.classList.add("hidden");
  audioSystem.init();
  setStatus("Locked in. Track the creatures.");
});

controls.addEventListener("unlock", () => {
  overlay.classList.remove("hidden");
  if (needsRespawn) {
    setStatus("You were overwhelmed. Click Respawn to dive back in.");
    startButton.textContent = "Respawn";
  } else {
    setStatus("Paused. Click the button to resume.");
    startButton.textContent = "Enter The Vibe";
  }
  updateStats();
});

const handlePlayerDeath = () => {
  if (!alive) return;
  alive = false;
  needsRespawn = true;
  setStatus("Vital systems offline. Click Respawn to try again.");
  startButton.textContent = "Respawn";
  overlay.classList.remove("hidden");
  if (controls.isLocked) {
    let onGround = false;
    controls.unlock();
  }
};

const damagePlayer = (amount: number) => {
  if (!alive) return;
  health = Math.max(0, health - amount);
  flashDamage();
  updateHealthUI();
  lastDamageAt = performance.now();
  if (health <= 0) {
    handlePlayerDeath();
  } else {
    setStatus("Vitals hit! Keep moving.");
  }
};

const clearEnemies = () => {
  while (enemies.length > 0) {
    removeEnemy(enemies[0]);
  }
};

const respawnPlayer = () => {
  health = MAX_HEALTH;
  alive = true;
  needsRespawn = false;
  updateHealthUI();
  ammo = Math.floor(MAX_AMMO * 0.6);
  updateAmmoUI();
  velocity.set(0, 0, 0);
  placePlayerAtSafeSpot();
  clearEnemies();
  ensureEnemies();
  clearAmmoPickups();
  ensureAmmoPickups();
  clearProjectiles();
  setStatus("Systems restored. Track the creatures.");
  startButton.textContent = "Enter The Vibe";
  lastDamageAt = performance.now();
};

updateHealthUI();
updateAmmoUI();

const ambient = new THREE.HemisphereLight(0x99f6e4, 0x201c3f, 0.95);
scene.add(ambient);

const sun = new THREE.DirectionalLight(0xfacc15, 1.55);
sun.position.set(40, 60, 20);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
scene.add(sun);

const floorGeometry = new THREE.PlaneGeometry(arenaSize, arenaSize, 140, 140);
floorGeometry.rotateX(-Math.PI / 2);

function baseTerrainHeight(x: number, z: number) {
  const ridge = Math.sin(x * 0.03) * 1.0 + Math.cos(z * 0.035) * 0.9;
  const ripple = Math.sin((x + z) * 0.06) * 0.6;
  const radial = Math.cos(Math.sqrt(x * x + z * z) * 0.02) * 0.4;
  let hills = 0;
  hillCenters.forEach((hill) => {
    const dx = x - hill.x;
    const dz = z - hill.z;
    const distSq = dx * dx + dz * dz;
    hills += hill.height * Math.exp(-distSq / (2 * hill.radius * hill.radius));
  });
  return (ridge + ripple + radial) * 0.35 + hills;
}

function getTerrainHeight(x: number, z: number) {
  return baseTerrainHeight(x, z);
}

function applyTerrainHeight(geometry: THREE.PlaneGeometry) {
  const position = geometry.attributes.position;
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i);
    const z = position.getZ(i);
    const height = getTerrainHeight(x, z);
    position.setY(i, height);
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
}

applyTerrainHeight(floorGeometry);

const floorMaterial = new THREE.MeshStandardMaterial({
  map: grassTexture,
  roughness: 0.85,
  metalness: 0.04,
});

const floor = new THREE.Mesh(floorGeometry, floorMaterial);
floor.receiveShadow = true;
scene.add(floor);
floor.userData.walkable = true;
walkableSurfaces.push(floor);

function createSkyTexture() {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const gradient = ctx.createLinearGradient(0, 0, 0, size);
  gradient.addColorStop(0, "#040b1e");
  gradient.addColorStop(0.3, "#0d2960");
  gradient.addColorStop(1, "#85c3ff");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

function createSkyDome() {
  const texture = createSkyTexture();
  if (!texture) return;
  const skyGeometry = new THREE.SphereGeometry(1200, 32, 32);
  const skyMaterial = new THREE.MeshBasicMaterial({
    map: texture,
    side: THREE.BackSide,
    depthWrite: false,
  });
  const sky = new THREE.Mesh(skyGeometry, skyMaterial);
  scene.add(sky);
}

function createCloudTexture() {
  const width = 256;
  const height = 128;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "rgba(255,255,255,0)";
  ctx.fillRect(0, 0, width, height);
  const blobs = 8;
  for (let i = 0; i < blobs; i += 1) {
    const x = Math.random() * width;
    const y = height / 2 + (Math.random() - 0.5) * 25;
    const rad = 35 + Math.random() * 45;
    const gradient = ctx.createRadialGradient(x, y, rad * 0.2, x, y, rad);
    gradient.addColorStop(0, "rgba(255,255,255,0.9)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

function spawnClouds(count = 16) {
  const cloudTexture = createCloudTexture();
  if (!cloudTexture) return;
  for (let i = 0; i < count; i += 1) {
    const cloud = new THREE.Mesh(
      new THREE.PlaneGeometry(80, 30),
      new THREE.MeshBasicMaterial({
        map: cloudTexture.clone(),
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
      }),
    );
    cloud.position.set(
      (Math.random() - 0.5) * arenaSize,
      65 + Math.random() * 15,
      (Math.random() - 0.5) * arenaSize,
    );
    cloud.rotation.x = -Math.PI / 2.4;
    cloud.rotation.z = Math.random() * Math.PI * 2;
    const scale = 0.8 + Math.random() * 1.4;
    cloud.scale.multiplyScalar(scale);
    clouds.push(cloud);
    scene.add(cloud);
  }
}

const MAX_ENEMIES = 6;
const enemySeek = new THREE.Vector3();
const spawnPoint = new THREE.Vector3();

function pointAwayFromCenter(minDistance: number, maxRadius: number) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const x = (Math.random() - 0.5) * maxRadius * 2;
    const z = (Math.random() - 0.5) * maxRadius * 2;
    if (Math.hypot(x, z) >= minDistance) {
      return { x, z };
    }
  }
  const angle = Math.random() * Math.PI * 2;
  return {
    x: Math.cos(angle) * minDistance,
    z: Math.sin(angle) * minDistance,
  };
}

function collidesWithBlocks(
  position: THREE.Vector3,
  radius = PLAYER_RADIUS + 0.2,
) {
  const top = position.y;
  const bottom = position.y - PLAYER_HEIGHT;
  for (const block of solidBlocks) {
    const bounds = block.userData.bounds as THREE.Box3 | undefined;
    if (!bounds) continue;
    if (top < bounds.min.y || bottom > bounds.max.y) continue;
    if (
      position.x + radius < bounds.min.x ||
      position.x - radius > bounds.max.x ||
      position.z + radius < bounds.min.z ||
      position.z - radius > bounds.max.z
    ) {
      continue;
    }
    return true;
  }
  return false;
}

function findSafeSpawn(target: THREE.Vector3) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    const radius = 6 + attempt * 2;
    const angle = Math.random() * Math.PI * 2;
    const x = THREE.MathUtils.clamp(
      Math.cos(angle) * radius,
      -arenaHalf + 8,
      arenaHalf - 8,
    );
    const z = THREE.MathUtils.clamp(
      Math.sin(angle) * radius,
      -arenaHalf + 8,
      arenaHalf - 8,
    );
    const y = getTerrainHeight(x, z) + PLAYER_HEIGHT;
    target.set(x, y, z);
    if (!collidesWithBlocks(target)) {
      return target;
    }
  }
  target.set(0, getTerrainHeight(0, 0) + PLAYER_HEIGHT, 0);
  return target;
}

function placePlayerAtSafeSpot() {
  const spawn = findSafeSpawn(spawnPoint);
  player.position.copy(spawn);
}

function addStaticCollider(bounds: THREE.Box3, walkable = false) {
  const collider = new THREE.Mesh();
  collider.userData.bounds = bounds.clone();
  collider.userData.walkable = walkable;
  solidBlocks.push(collider);
  if (walkable) {
    walkableSurfaces.push(collider);
  }
}

function registerCollider(mesh: THREE.Mesh, walkable = false) {
  mesh.updateMatrixWorld(true);
  mesh.userData.bounds = new THREE.Box3().setFromObject(mesh);
  mesh.userData.walkable = walkable;
  solidBlocks.push(mesh);
  if (walkable) {
    walkableSurfaces.push(mesh);
  }
}

const downVector = new THREE.Vector3(0, -1, 0);
const supportRaycaster = new THREE.Raycaster(
  new THREE.Vector3(),
  downVector,
  0,
  PLAYER_HEIGHT + 4,
);
const supportRayOrigin = new THREE.Vector3();

function getSupportHeight(position: THREE.Vector3) {
  let support = getTerrainHeight(position.x, position.z);
  supportRayOrigin.copy(position);
  supportRayOrigin.y += PLAYER_HEIGHT * 0.5;
  supportRaycaster.set(supportRayOrigin, downVector);
  supportRaycaster.far = PLAYER_HEIGHT * 1.5 + 4;
  const hits = supportRaycaster.intersectObjects(walkableSurfaces, true);
  for (const hit of hits) {
    if (hit.point.y <= position.y + 0.1) {
      support = Math.max(support, hit.point.y);
      break;
    }
  }
  return support + PLAYER_HEIGHT;
}

function createBaseWorld() {}

function createPerimeterHills() {
  const wallMaterial = new THREE.MeshStandardMaterial({
    color: 0x14532d,
    emissive: 0x052e16,
    emissiveIntensity: 0.45,
    roughness: 0.5,
    metalness: 0.2,
  });
  const wallHeight = 9;
  const wallThickness = 4;
  const configs = [
    {
      width: arenaSize + wallThickness * 2,
      depth: wallThickness,
      x: 0,
      z: arenaHalf + wallThickness / 2,
    },
    {
      width: arenaSize + wallThickness * 2,
      depth: wallThickness,
      x: 0,
      z: -arenaHalf - wallThickness / 2,
    },
    {
      width: wallThickness,
      depth: arenaSize + wallThickness * 2,
      x: arenaHalf + wallThickness / 2,
      z: 0,
    },
    {
      width: wallThickness,
      depth: arenaSize + wallThickness * 2,
      x: -arenaHalf - wallThickness / 2,
      z: 0,
    },
  ];

  configs.forEach((cfg) => {
    const wall = new THREE.Mesh(
      new THREE.BoxGeometry(cfg.width, wallHeight, cfg.depth),
      wallMaterial,
    );
    wall.position.set(cfg.x, wallHeight / 2, cfg.z);
    wall.castShadow = true;
    wall.receiveShadow = true;
    scene.add(wall);
    registerCollider(wall);
  });
}

function spawnTrees(count = 30) {
  const trunkMaterial = new THREE.MeshStandardMaterial({
    color: 0x713f12,
    roughness: 0.8,
    metalness: 0.15,
  });

  for (let i = 0; i < count; i += 1) {
    const height = 2.8 + Math.random() * 2.5;
    const radius = 0.2 + Math.random() * 0.1;
    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(radius, radius * 1.2, height, 6),
      trunkMaterial.clone(),
    );
    const maxRadius = arenaHalf - 12;
    const { x, z } = pointAwayFromCenter(SAFE_SPAWN_RADIUS + 2, maxRadius);
    const ground = getTerrainHeight(x, z);
    trunk.position.set(x, ground + height / 2, z);
    trunk.castShadow = true;
    trunk.receiveShadow = true;

    const canopy = new THREE.Mesh(
      new THREE.ConeGeometry(1.4 + Math.random() * 0.8, 2.5 + Math.random(), 8),
      new THREE.MeshStandardMaterial({
        color: 0x15803d,
        emissive: 0x022c22,
        emissiveIntensity: 0.25,
        roughness: 0.6,
        metalness: 0.2,
      }),
    );
    const canopyHeight = canopy.geometry.parameters.height ?? 2.5;
    canopy.position.y = height / 2 + canopyHeight / 2;
    canopy.castShadow = true;
    trunk.add(canopy);

    registerCollider(trunk);
    scene.add(trunk);
  }
}

function spawnRocks(count = 18) {
  for (let i = 0; i < count; i += 1) {
    const size = 0.8 + Math.random() * 1.2;
    const rock = new THREE.Mesh(
      new THREE.DodecahedronGeometry(size, 0),
      new THREE.MeshStandardMaterial({
        color: 0x475569,
        roughness: 0.9,
        metalness: 0.1,
      }),
    );
    const maxRadius = arenaHalf - 10;
    const { x, z } = pointAwayFromCenter(SAFE_SPAWN_RADIUS + 4, maxRadius);
    const ground = getTerrainHeight(x, z);
    rock.position.set(x, ground + size / 2, z);
    rock.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, 0);
    rock.castShadow = true;
    rock.receiveShadow = true;
    registerCollider(rock, true);
    scene.add(rock);
  }
}

function spawnHouses(count = 3) {
  const floorMaterial = new THREE.MeshStandardMaterial({
    color: 0x80654a,
    roughness: 0.9,
  });
  const wallMaterial = new THREE.MeshStandardMaterial({
    color: 0xe2ddd0,
    roughness: 0.7,
    metalness: 0.1,
  });
  const roofMaterial = new THREE.MeshStandardMaterial({
    color: 0x9a3412,
    roughness: 0.5,
    metalness: 0.2,
  });

  for (let i = 0; i < count; i += 1) {
    const width = 10 + Math.random() * 4;
    const depth = 8 + Math.random() * 3;
    const wallHeight = 4 + Math.random() * 0.7;
    const offsets = [
      { dx: -width / 2, dz: -depth / 2 },
      { dx: width / 2, dz: -depth / 2 },
      { dx: -width / 2, dz: depth / 2 },
      { dx: width / 2, dz: depth / 2 },
    ];
    let x = 0;
    let z = 0;
    let cornerHeights: number[] = [];
    let baseHeight = 0;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      ({ x, z } = pointAwayFromCenter(
        SAFE_SPAWN_RADIUS + 10,
        arenaHalf - 30,
      ));
      cornerHeights = offsets.map((off) =>
        getTerrainHeight(x + off.dx, z + off.dz),
      );
      const minH = Math.min(...cornerHeights);
      const maxH = Math.max(...cornerHeights);
      if (maxH - minH <= 0.6 || attempt === 14) {
        baseHeight = minH;
        break;
      }
    }
    const maxCorner = Math.max(...cornerHeights);
    const foundationHeight = Math.max(0.5, maxCorner - baseHeight + 0.25);

    const group = new THREE.Group();
    group.position.set(x, baseHeight, z);

    const foundation = new THREE.Mesh(
      new THREE.BoxGeometry(width + 0.8, foundationHeight, depth + 0.8),
      new THREE.MeshStandardMaterial({
        color: 0x3b2f22,
        roughness: 0.9,
      }),
    );
    foundation.position.y = foundationHeight / 2;
    foundation.receiveShadow = true;
    group.add(foundation);

    const floor = new THREE.Mesh(
      new THREE.BoxGeometry(width, 0.2, depth),
      floorMaterial.clone(),
    );
    floor.position.y = foundationHeight + 0.05;
    floor.receiveShadow = true;
    group.add(floor);

    const wallThickness = 0.35;
    const doorWidth = 2.2;
    const wallY = foundationHeight + wallHeight / 2;

    const walls: THREE.Mesh[] = [];

    const leftWall = new THREE.Mesh(
      new THREE.BoxGeometry(wallThickness, wallHeight, depth),
      wallMaterial.clone(),
    );
    leftWall.position.set(-width / 2 + wallThickness / 2, wallY, 0);
    walls.push(leftWall);

    const rightWall = leftWall.clone();
    rightWall.position.x = width / 2 - wallThickness / 2;
    walls.push(rightWall);

    const backWall = new THREE.Mesh(
      new THREE.BoxGeometry(width, wallHeight, wallThickness),
      wallMaterial.clone(),
    );
    backWall.position.set(0, wallY, -depth / 2 + wallThickness / 2);
    walls.push(backWall);

    const frontSegmentWidth = (width - doorWidth) / 2;
    const frontLeft = new THREE.Mesh(
      new THREE.BoxGeometry(frontSegmentWidth, wallHeight, wallThickness),
      wallMaterial.clone(),
    );
    frontLeft.position.set(
      -width / 2 + frontSegmentWidth / 2,
      wallY,
      depth / 2 - wallThickness / 2,
    );
    walls.push(frontLeft);

    const frontRight = frontLeft.clone();
    frontRight.position.x = width / 2 - frontSegmentWidth / 2;
    walls.push(frontRight);

    walls.forEach((wall) => {
      wall.castShadow = true;
      wall.receiveShadow = true;
      group.add(wall);
    });

    const roof = new THREE.Mesh(
      new THREE.ConeGeometry(Math.max(width, depth) * 0.8, 3, 4, 1),
      roofMaterial.clone(),
    );
    roof.position.y = foundationHeight + wallHeight + 1.5;
    roof.rotation.y = Math.PI / 4;
    roof.castShadow = true;
    group.add(roof);

    houses.push(group);
    scene.add(group);
    group.updateMatrixWorld(true);

    const ceilingBounds = new THREE.Box3(
      new THREE.Vector3(
        group.position.x - width / 2 + 0.6,
        group.position.y + foundationHeight + wallHeight - 0.3,
        group.position.z - depth / 2 + 0.6,
      ),
      new THREE.Vector3(
        group.position.x + width / 2 - 0.6,
        group.position.y + foundationHeight + wallHeight + 0.4,
        group.position.z + depth / 2 - 0.6,
      ),
    );
    addStaticCollider(ceilingBounds);

    registerCollider(foundation, true);
    walls.forEach((wall) => registerCollider(wall, false));
    registerCollider(roof, true);
  }
}

const creaturePalette = [0x8b5cf6, 0xec4899, 0x22d3ee, 0xfbbf24];

function spawnEnemy() {
  const group = new THREE.Group();
  const baseColor =
    creaturePalette[Math.floor(Math.random() * creaturePalette.length)];

  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: baseColor,
    emissive: baseColor,
    emissiveIntensity: 0.22,
    roughness: 0.35,
    metalness: 0.45,
  });

  const body = new THREE.Mesh(new THREE.BoxGeometry(1.2, 2.4, 1.2), bodyMaterial);
  body.position.y = 1.2;
  body.castShadow = true;
  body.receiveShadow = true;

  const headMaterial = bodyMaterial.clone();
  headMaterial.emissiveIntensity = 0.35;
  const head = new THREE.Mesh(new THREE.OctahedronGeometry(0.7), headMaterial);
  head.position.y = 2.6;
  head.castShadow = true;

  const eye = new THREE.Mesh(
    new THREE.SphereGeometry(0.15, 8, 8),
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xffffff,
      emissiveIntensity: 0.65,
      roughness: 0.1,
      metalness: 0.1,
    }),
  );
  eye.position.set(0, 0, 0.55);
  head.add(eye);

  const armGeometry = new THREE.CylinderGeometry(0.15, 0.2, 1.6, 6);
  const leftArm = new THREE.Mesh(armGeometry, bodyMaterial.clone());
  leftArm.position.set(-0.9, 1.2, 0);
  leftArm.rotation.z = 0.7;
  leftArm.castShadow = true;
  const rightArm = leftArm.clone();
  rightArm.position.x = 0.9;
  rightArm.rotation.z = -0.7;

  const parts = [body, head, leftArm, rightArm];
  const kind: EnemyKind = Math.random() < 0.65 ? "melee" : "ranged";

  if (kind === "ranged") {
    const orbit = new THREE.Mesh(
      new THREE.TorusGeometry(0.8, 0.08, 12, 32),
      new THREE.MeshStandardMaterial({
        color: 0xf97316,
        emissive: 0xf97316,
        emissiveIntensity: 0.4,
        roughness: 0.2,
        metalness: 0.6,
      }),
    );
    orbit.rotation.x = Math.PI / 2;
    orbit.position.y = 2.3;

    const drone = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.35),
      new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: 0xffe066,
        emissiveIntensity: 0.8,
        roughness: 0.1,
        metalness: 0.5,
      }),
    );
    drone.position.set(0, 0, 0.8);
    orbit.add(drone);

    const shoulderPad = new THREE.Mesh(
      new THREE.ConeGeometry(0.4, 0.5, 6),
      new THREE.MeshStandardMaterial({
        color: 0x0ea5e9,
        emissive: 0x0ea5e9,
        emissiveIntensity: 0.5,
        roughness: 0.2,
        metalness: 0.6,
      }),
    );
    shoulderPad.position.set(0.6, 1.5, 0);
    shoulderPad.rotation.z = -Math.PI / 2;

    group.add(orbit, shoulderPad);
    parts.push(orbit, drone, shoulderPad);
  }

  group.add(body, head, leftArm, rightArm);

  const { x: spawnX, z: spawnZ } = pointAwayFromCenter(
    SAFE_SPAWN_RADIUS + 8,
    120,
  );
  group.position.set(spawnX, 0, spawnZ);
  group.position.y = getTerrainHeight(spawnX, spawnZ);

  const velocity = new THREE.Vector3();
  const enemy: Enemy = {
    group,
    velocity,
    health: kind === "melee" ? 3 : 2,
    parts,
    attackCooldown:
      kind === "melee"
        ? 1000 + Math.random() * 800
        : 1600 + Math.random() * 900,
    lastAttack: 0,
    kind,
  };

  parts.forEach((part) => {
    part.userData.enemy = enemy;
    enemyHitParts.push(part);
  });

  scene.add(group);
  enemies.push(enemy);
  updateStats();
}

function ensureEnemies(count = MAX_ENEMIES) {
  while (enemies.length < count) {
    spawnEnemy();
  }
}

createSkyDome();
spawnClouds();
createBaseWorld();
createPerimeterHills();
spawnTrees();
spawnRocks();
spawnHouses();
placePlayerAtSafeSpot();
ensureEnemies();

const ammoPickupMaterial = new THREE.MeshStandardMaterial({
  color: 0xfde68a,
  emissive: 0xfcd34d,
  emissiveIntensity: 0.4,
  roughness: 0.25,
  metalness: 0.3,
});

const ammoPickupGeometry = new THREE.DodecahedronGeometry(0.6, 0);
const MAX_AMMO_PICKUPS = 6;

function spawnAmmoPickup() {
  const mesh = new THREE.Mesh(ammoPickupGeometry, ammoPickupMaterial.clone());
  const { x, z } = pointAwayFromCenter(SAFE_SPAWN_RADIUS + 5, 110);
  const ground = getTerrainHeight(x, z);
  mesh.position.set(x, ground + 0.6, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.baseY = mesh.position.y;
  ammoPickups.push(mesh);
  scene.add(mesh);
}

function ensureAmmoPickups(count = MAX_AMMO_PICKUPS) {
  while (ammoPickups.length < count) {
    spawnAmmoPickup();
  }
}

function clearAmmoPickups() {
  while (ammoPickups.length) {
    const mesh = ammoPickups.pop();
    if (mesh) {
      scene.remove(mesh);
    }
  }
}

ensureAmmoPickups();

function clearProjectiles() {
  while (enemyProjectiles.length) {
    const proj = enemyProjectiles.pop();
    if (proj) {
      scene.remove(proj.mesh);
    }
  }
}

const velocity = new THREE.Vector3();
const direction = new THREE.Vector3();

const keys = {
  forward: false,
  backward: false,
  left: false,
  right: false,
};

const handleKeyDown = (event: KeyboardEvent) => {
  switch (event.code) {
    case "KeyW":
    case "ArrowUp":
      keys.forward = true;
      break;
    case "KeyS":
    case "ArrowDown":
      keys.backward = true;
      break;
    case "KeyA":
    case "ArrowLeft":
      keys.left = true;
      break;
    case "KeyD":
    case "ArrowRight":
      keys.right = true;
      break;
    case "Space":
      if (canJump) {
        velocity.y += 110;
      }
      canJump = false;
      break;
    default:
      break;
  }
};

const handleKeyUp = (event: KeyboardEvent) => {
  switch (event.code) {
    case "KeyW":
    case "ArrowUp":
      keys.forward = false;
      break;
    case "KeyS":
    case "ArrowDown":
      keys.backward = false;
      break;
    case "KeyA":
    case "ArrowLeft":
      keys.left = false;
      break;
    case "KeyD":
    case "ArrowRight":
      keys.right = false;
      break;
    default:
      break;
  }
};

document.addEventListener("keydown", handleKeyDown);
document.addEventListener("keyup", handleKeyUp);

let canJump = false;
const clock = new THREE.Clock();
let grounded = false;
let lastFootstepTime = 0;
const previousPlayerPosition = new THREE.Vector3();


const shootRay = new THREE.Raycaster();
const shotIndicatorMaterial = new THREE.MeshBasicMaterial({
  color: 0xffffff,
  transparent: true,
  opacity: 0.85,
});
const shotIndicator = new THREE.Mesh(
  new THREE.SphereGeometry(0.15, 10, 10),
  shotIndicatorMaterial,
);
shotIndicator.visible = false;
scene.add(shotIndicator);

const removeEnemy = (enemy: Enemy) => {
  scene.remove(enemy.group);
  const idx = enemies.indexOf(enemy);
  if (idx >= 0) {
    enemies.splice(idx, 1);
  }
  enemy.parts.forEach((part) => {
    const partIdx = enemyHitParts.indexOf(part);
    if (partIdx >= 0) {
      enemyHitParts.splice(partIdx, 1);
    }
    delete part.userData.enemy;
  });
  updateStats();
};

const damageEnemy = (enemy: Enemy, hitPart: THREE.Mesh) => {
  const material = hitPart.material as THREE.MeshStandardMaterial;
  if (material) {
    const baseIntensity =
      typeof material.emissiveIntensity === "number"
        ? material.emissiveIntensity
        : 0.2;
    gsap.fromTo(
      material,
      { emissiveIntensity: baseIntensity + 0.6 },
      {
        emissiveIntensity: baseIntensity,
        duration: 0.3,
        ease: "power2.out",
      },
    );
  }

  enemy.health -= 1;
  if (enemy.health <= 0) {
    defeated += 1;
    setStatus("Enemy dissipated!");
    removeEnemy(enemy);
    setTimeout(() => ensureEnemies(), 800);
  } else {
    setStatus("Direct hit! Keep firing.");
  }
};

const handleShot = () => {
  if (!controls.isLocked) {
    setStatus("Capture the pointer first.");
    return;
  }

  if (ammo <= 0) {
    playSound("empty");
    setStatus("Out of ammo! Find glowing charges.");
    return;
  }
  ammo -= 1;
  updateAmmoUI();
  playSound("shoot");

  shootRay.setFromCamera(new THREE.Vector2(0, 0), camera);
  const enemyIntersects = shootRay.intersectObjects(enemyHitParts, false);
  const wallIntersects = shootRay.intersectObjects(solidBlocks, false);
  weaponBarrel.getWorldPosition(muzzleWorld);
  const tracer = spawnShotTracer(muzzleWorld, shootRay.ray.direction);
  tracer.onHit = () => {
    scene.remove(tracer.mesh);
    const index = shotVfx.indexOf(tracer);
    if (index >= 0) shotVfx.splice(index, 1);
  };

  shotIndicator.visible = true;
  shotIndicator.position.copy(camera.position);
  gsap.fromTo(
    shotIndicator.scale,
    { x: 0.05, y: 0.05, z: 0.05 },
    {
      x: 0.4,
      y: 0.4,
      z: 0.4,
      duration: 0.15,
      ease: "power2.out",
      onComplete: () => {
        shotIndicator.visible = false;
      },
    },
  );

  gsap.fromTo(
    weaponGroup.rotation,
    { x: -0.05 },
    { x: 0, duration: 0.2, ease: "power3.out" },
  );
  const muzzleMaterial = muzzleFlash.material as THREE.MeshBasicMaterial;
  gsap.fromTo(
    muzzleMaterial,
    { opacity: 0.9 },
    { opacity: 0, duration: 0.2, ease: "power1.out" },
  );

  if (enemyIntersects.length > 0) {
    const enemyHit = enemyIntersects[0];
    const wallHit = wallIntersects.length > 0 ? wallIntersects[0] : null;
    const wallCloser =
      wallHit !== null && wallHit.distance < enemyHit.distance - 0.01;

    tracer.travelDistance =
      wallCloser && wallHit ? wallHit.distance : enemyHit.distance;

    if (wallCloser) {
      setStatus("Shot blocked by terrain.");
    } else {
      const mesh = enemyHit.object as THREE.Mesh;
      const enemy = mesh.userData.enemy as Enemy | undefined;
      if (enemy) {
        damageEnemy(enemy, mesh);
      }
    }
  } else if (wallIntersects.length > 0) {
    tracer.travelDistance = wallIntersects[0].distance;
    setStatus("Shot blocked by terrain.");
  } else {
    setStatus("Missed! Track their glow and try again.");
  }
};

document.addEventListener("mousedown", handleShot);

const arenaLimit = arenaHalf - 2;

const fireEnemyProjectile = (enemy: Enemy) => {
  const dir = new THREE.Vector3()
    .subVectors(player.position, enemy.group.position)
    .setY(0.1)
    .normalize();
  const projectile = new THREE.Mesh(
    projectileGeometry,
    projectileMaterial.clone(),
  );
  projectile.position.copy(enemy.group.position);
  projectile.position.y += 1.6;

  const speed = 45;
  const entry: Projectile = {
    mesh: projectile,
    velocity: dir.multiplyScalar(speed),
    damage: 12,
    born: performance.now(),
    lifespan: 4000,
  };
  enemyProjectiles.push(entry);
  scene.add(projectile);
  playSound("enemyShot");
};

const updateEnemyProjectiles = (delta: number) => {
  const now = performance.now();
  for (let i = enemyProjectiles.length - 1; i >= 0; i -= 1) {
    const projectile = enemyProjectiles[i];
    projectile.mesh.position.addScaledVector(projectile.velocity, delta);

    let blocked = false;
    for (const block of solidBlocks) {
      const bounds = block.userData.bounds as THREE.Box3 | undefined;
      if (!bounds) continue;
      const radius = 0.2;
      if (
        projectile.mesh.position.y + radius < bounds.min.y ||
        projectile.mesh.position.y - radius > bounds.max.y
      ) {
        continue;
      }

      if (
        projectile.mesh.position.x + radius < bounds.min.x ||
        projectile.mesh.position.x - radius > bounds.max.x ||
        projectile.mesh.position.z + radius < bounds.min.z ||
        projectile.mesh.position.z - radius > bounds.max.z
      ) {
        continue;
      }

      blocked = true;
      break;
    }

    if (blocked) {
      scene.remove(projectile.mesh);
      enemyProjectiles.splice(i, 1);
      continue;
    }

    if (
      projectile.mesh.position.distanceTo(player.position) <
      PLAYER_RADIUS
    ) {
      damagePlayer(projectile.damage);
      scene.remove(projectile.mesh);
      enemyProjectiles.splice(i, 1);
      continue;
    }

    if (now - projectile.born > projectile.lifespan) {
      scene.remove(projectile.mesh);
      enemyProjectiles.splice(i, 1);
    }
  }
};

const updateClouds = (delta: number) => {
  clouds.forEach((cloud) => {
    cloud.position.x += delta * 3;
    if (cloud.position.x > arenaHalf) {
      cloud.position.x = -arenaHalf;
    }
    cloud.lookAt(camera.position.x, cloud.position.y, camera.position.z);
  });
};

const updateShotVfx = (delta: number) => {
  for (let i = shotVfx.length - 1; i >= 0; i -= 1) {
    const vfx = shotVfx[i];
    const move = delta * vfx.velocity.length();
    vfx.mesh.position.addScaledVector(vfx.velocity, delta);
    vfx.traveled += move;
    if (vfx.traveled >= vfx.travelDistance) {
      vfx.onHit?.();
      continue;
    }
    vfx.life -= delta;
    const mat = vfx.mesh.material as THREE.MeshBasicMaterial;
    mat.opacity = Math.max(0, vfx.life / vfx.maxLife);
    if (vfx.life <= 0) {
      scene.remove(vfx.mesh);
      shotVfx.splice(i, 1);
    }
  }
};

const regenerateHealth = (delta: number) => {
  if (!alive || needsRespawn) return;
  if (health >= MAX_HEALTH) return;
  if (performance.now() - lastDamageAt < REGEN_DELAY_MS) return;
  const prev = health;
  health = Math.min(MAX_HEALTH, health + REGEN_RATE * delta);
  if (health !== prev) {
    updateHealthUI();
  }
};

const updateEnemies = (delta: number) => {
  const now = performance.now();
  enemies.forEach((enemy) => {
    enemySeek.subVectors(player.position, enemy.group.position);
    enemySeek.y = 0;
    const distance = enemySeek.length() || 1;
    enemySeek.normalize();

    if (enemy.kind === "melee") {
      const chaseStrength = distance > 5 ? 1.2 : 0.4;
      enemy.velocity.addScaledVector(enemySeek, chaseStrength * delta);
    } else {
      const desired = 18;
      const pushDir =
        distance < desired - 4 ? -1 : distance > desired + 6 ? 1 : 0;
      enemy.velocity.addScaledVector(enemySeek, pushDir * 1.2 * delta);
    }

    enemy.velocity.x += (Math.random() - 0.5) * 0.8 * delta;
    enemy.velocity.z += (Math.random() - 0.5) * 0.8 * delta;
    enemy.velocity.multiplyScalar(enemy.kind === "melee" ? 0.98 : 0.985);

    enemy.group.position.addScaledVector(enemy.velocity, delta * 10);
    enemy.group.position.y = getTerrainHeight(
      enemy.group.position.x,
      enemy.group.position.z,
    );

    enemy.group.position.x = THREE.MathUtils.clamp(
      enemy.group.position.x,
      -arenaLimit,
      arenaLimit,
    );
    enemy.group.position.z = THREE.MathUtils.clamp(
      enemy.group.position.z,
      -arenaLimit,
      arenaLimit,
    );

    resolveEnemyCollisions(enemy);

    enemy.group.lookAt(
      player.position.x,
      enemy.group.position.y + 1.5,
      player.position.z,
    );

    if (enemy.kind === "melee") {
      const attackRange = 2.2;
      if (
        distance < attackRange &&
        now - enemy.lastAttack >= enemy.attackCooldown
      ) {
        enemy.lastAttack = now;
        damagePlayer(15);
        velocity.x += enemySeek.x * 60;
        velocity.z += enemySeek.z * 60;
      }
    } else if (
      distance > 6 &&
      distance < 45 &&
      now - enemy.lastAttack >= enemy.attackCooldown
    ) {
      enemy.lastAttack = now;
      fireEnemyProjectile(enemy);
    }
  });
};

const collectAmmoPickup = (pickup: THREE.Mesh) => {
  scene.remove(pickup);
  const index = ammoPickups.indexOf(pickup);
  if (index >= 0) ammoPickups.splice(index, 1);
  ammo = Math.min(MAX_AMMO, ammo + PICKUP_AMMO);
  updateAmmoUI();
  setStatus("Picked up ammo. Keep roaming.");
  setTimeout(() => ensureAmmoPickups(), 500);
};

const updateAmmoPickups = (delta: number) => {
  const time = performance.now() * 0.002;
  ammoPickups.forEach((mesh, index) => {
    const baseY = mesh.userData.baseY ?? 0.6;
    mesh.position.y = baseY + Math.sin(time + index) * 0.2;
    mesh.rotation.y += delta * 0.8;
    if (mesh.position.distanceTo(player.position) < 2) {
      collectAmmoPickup(mesh);
    }
  });
};

const resolvePlayerCollisions = (prevPos: THREE.Vector3) => {
  const pos = player.position;

  for (const block of solidBlocks) {
    const bounds = block.userData.bounds as THREE.Box3 | undefined;
    if (!bounds) continue;

    const playerTop = pos.y + PLAYER_HEIGHT * 0.5;
    const playerBottom = pos.y - PLAYER_HEIGHT * 0.2;
    if (playerTop < bounds.min.y || playerBottom > bounds.max.y) continue;

    const minX = bounds.min.x - PLAYER_RADIUS;
    const maxX = bounds.max.x + PLAYER_RADIUS;
    const minZ = bounds.min.z - PLAYER_RADIUS;
    const maxZ = bounds.max.z + PLAYER_RADIUS;

    const insideNow =
      pos.x >= minX && pos.x <= maxX && pos.z >= minZ && pos.z <= maxZ;
    if (!insideNow) continue;

    const prevTop = prevPos.y + PLAYER_HEIGHT * 0.5;
    const prevBottom = prevPos.y - PLAYER_HEIGHT * 0.2;
    const insideBefore =
      prevTop >= bounds.min.y &&
      prevBottom <= bounds.max.y &&
      prevPos.x >= minX &&
      prevPos.x <= maxX &&
      prevPos.z >= minZ &&
      prevPos.z <= maxZ;

    if (!insideBefore) {
      pos.copy(prevPos);
      velocity.x = 0;
      velocity.z = 0;
      velocity.y = Math.min(0, velocity.y);
      break;
    }
  }
};

const resolveEnemyCollisions = (enemy: Enemy) => {
  const pos = enemy.group.position;
  const enemyTop = ENEMY_HEIGHT;
  const enemyBottom = 0;

  for (const block of solidBlocks) {
    const bounds = block.userData.bounds as THREE.Box3 | undefined;
    if (!bounds) continue;

    if (enemyTop < bounds.min.y || enemyBottom > bounds.max.y) continue;

    const minX = bounds.min.x - ENEMY_RADIUS;
    const maxX = bounds.max.x + ENEMY_RADIUS;
    const minZ = bounds.min.z - ENEMY_RADIUS;
    const maxZ = bounds.max.z + ENEMY_RADIUS;

    if (pos.x < minX || pos.x > maxX || pos.z < minZ || pos.z > maxZ) {
      continue;
    }

    const penLeft = pos.x - minX;
    const penRight = maxX - pos.x;
    const penFront = maxZ - pos.z;
    const penBack = pos.z - minZ;

    const smallest = Math.min(penLeft, penRight, penFront, penBack);

    if (smallest === penLeft) {
      pos.x = minX;
      enemy.velocity.x = Math.min(0, enemy.velocity.x);
    } else if (smallest === penRight) {
      pos.x = maxX;
      enemy.velocity.x = Math.max(0, enemy.velocity.x);
    } else if (smallest === penBack) {
      pos.z = minZ;
      enemy.velocity.z = Math.min(0, enemy.velocity.z);
    } else {
      pos.z = maxZ;
      enemy.velocity.z = Math.max(0, enemy.velocity.z);
    }
  }
};

const animate = () => {
  requestAnimationFrame(animate);

  const delta = Math.min(0.05, clock.getDelta());
  let onGround = false;
  previousPlayerPosition.copy(player.position);

  if (controls.isLocked) {

    velocity.x -= velocity.x * 10.0 * delta;
    velocity.z -= velocity.z * 10.0 * delta;
    velocity.y -= 9.8 * 65.0 * delta;

    direction.z = Number(keys.forward) - Number(keys.backward);
    direction.x = Number(keys.right) - Number(keys.left);
    direction.normalize();

    const moveSpeed = 165.0;
    if (keys.forward || keys.backward) {
      velocity.z -= direction.z * moveSpeed * delta;
    }
    if (keys.left || keys.right) {
      velocity.x -= direction.x * moveSpeed * delta;
    }

    const supportHeight = getSupportHeight(player.position);
    const groundedEpsilon = 0.1;
    if (player.position.y - supportHeight <= groundedEpsilon && velocity.y <= 0) {
      velocity.y = 0;
      canJump = true;
      player.position.y = supportHeight;
      onGround = true;
    }

    controls.moveRight(-velocity.x * delta);
    controls.moveForward(-velocity.z * delta);
    player.position.y += velocity.y * delta;

    if (player.position.y < supportHeight) {
      velocity.y = 0;
      player.position.y = supportHeight;
      canJump = true;
      onGround = true;
    }

    resolvePlayerCollisions(previousPlayerPosition);

    const pos = player.position;
    pos.x = THREE.MathUtils.clamp(pos.x, -arenaLimit, arenaLimit);
    pos.z = THREE.MathUtils.clamp(pos.z, -arenaLimit, arenaLimit);

    grounded = onGround;
    const moving = keys.forward || keys.backward || keys.left || keys.right;
    const nowTime = performance.now();
    if (moving && grounded && nowTime - lastFootstepTime > 420) {
      playSound("footstep");
      lastFootstepTime = nowTime;
    }
  } else {
    grounded = false;
  }

  const bobTime = performance.now() * 0.004;
  const bobOffset = Math.sin(bobTime) * 0.02;
  weaponGroup.position.lerp(
    new THREE.Vector3(
      weaponBasePosition.x,
      weaponBasePosition.y + bobOffset,
      weaponBasePosition.z,
    ),
    0.1,
  );

  updateEnemies(delta);
  updateAmmoPickups(delta);
  updateEnemyProjectiles(delta);
  updateClouds(delta);
  updateShotVfx(delta);
  regenerateHealth(delta);
  renderer.render(scene, camera);
};

animate();

window.addEventListener("resize", () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});
type ShotTracer = {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  life: number;
  maxLife: number;
  travelDistance: number;
  traveled: number;
  onHit?: () => void;
};

const spawnShotTracer = (origin: THREE.Vector3, direction: THREE.Vector3) => {
  const tracer = new THREE.Mesh(
    new THREE.CylinderGeometry(0.05, 0.05, 1.4, 6),
    new THREE.MeshBasicMaterial({
      color: 0xfff6a4,
      transparent: true,
      opacity: 0.95,
    }),
  );
  tracer.position.copy(origin);
  tracer.quaternion.setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    direction.clone().normalize(),
  );
  const velocity = direction.clone().normalize().multiplyScalar(280);
  const entry: ShotTracer = {
    mesh: tracer,
    velocity,
    life: 0.25,
    maxLife: 0.25,
    travelDistance: Infinity,
    traveled: 0,
  };
  shotVfx.push(entry);
  scene.add(tracer);
  return entry;
};
