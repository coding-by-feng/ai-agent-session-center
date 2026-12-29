/**
 * The shapes of the robot models other than the logo's robot: a head, a torso and two arms each. The 3D office
 * (components/3d/office/robotParts.ts) rounds and paints them and sits them at a desk.
 */
import * as THREE from 'three';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

import type { RobotModelType } from './robotModelMeta';

interface ModelPart {
  geometry?: THREE.BufferGeometry;
  position?: [number, number, number];
  visible?: boolean;
}

export interface RobotShapes {
  head: ModelPart;
  torso: ModelPart;
  armL: ModelPart;
  armR: ModelPart;
}

// ---------------------------------------------------------------------------
// Model Definitions
// ---------------------------------------------------------------------------

const modelDefs: Record<RobotModelType, RobotShapes> = {
  robot: {
    head: {},
    torso: {},
    armL: {},
    armR: {},
  },

  mech: {
    head: {
      geometry: new THREE.BoxGeometry(0.34, 0.2, 0.3),
      position: [0, 1.36, 0],
    },
    torso: {
      geometry: new THREE.BoxGeometry(0.42, 0.44, 0.26),
      position: [0, 0.87, 0],
    },
    armL: {
      geometry: new THREE.BoxGeometry(0.11, 0.3, 0.11),
      position: [-0.27, 1.07, 0],
    },
    armR: {
      geometry: new THREE.BoxGeometry(0.11, 0.3, 0.11),
      position: [0.27, 1.07, 0],
    },
  },

  drone: {
    head: {
      geometry: new THREE.SphereGeometry(0.14, 8, 8),
      position: [0, 1.2, 0],
    },
    torso: {
      geometry: new THREE.BoxGeometry(0.28, 0.18, 0.28),
      position: [0, 0.95, 0],
    },
    armL: {
      geometry: new THREE.BoxGeometry(0.22, 0.04, 0.06),
      position: [-0.25, 0.95, 0],
    },
    armR: {
      geometry: new THREE.BoxGeometry(0.22, 0.04, 0.06),
      position: [0.25, 0.95, 0],
    },
  },

  spider: {
    head: {
      geometry: new THREE.SphereGeometry(0.12, 8, 8),
      position: [0, 0.85, 0.1],
    },
    torso: {
      geometry: new THREE.BoxGeometry(0.36, 0.14, 0.32),
      position: [0, 0.65, 0],
    },
    armL: {
      geometry: new THREE.BoxGeometry(0.06, 0.22, 0.06),
      position: [-0.2, 0.65, -0.12],
    },
    armR: {
      geometry: new THREE.BoxGeometry(0.06, 0.22, 0.06),
      position: [0.2, 0.65, -0.12],
    },
  },

  orb: {
    head: {
      geometry: new THREE.SphereGeometry(0.1, 8, 8),
      position: [0, 1.28, 0],
    },
    torso: {
      geometry: new THREE.SphereGeometry(0.22, 12, 12),
      position: [0, 0.92, 0],
    },
    armL: {
      geometry: new THREE.BoxGeometry(0.06, 0.18, 0.06),
      position: [-0.24, 0.92, 0],
    },
    armR: {
      geometry: new THREE.BoxGeometry(0.06, 0.18, 0.06),
      position: [0.24, 0.92, 0],
    },
  },

  tank: {
    head: {
      geometry: new THREE.BoxGeometry(0.24, 0.18, 0.22),
      position: [0, 1.24, 0],
    },
    torso: {
      geometry: new THREE.BoxGeometry(0.44, 0.3, 0.26),
      position: [0, 0.87, 0],
    },
    armL: { visible: false },
    armR: {
      geometry: new THREE.BoxGeometry(0.14, 0.34, 0.14),
      position: [0.3, 0.87, 0],
    },
  },
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function getModelDef(type: RobotModelType): RobotShapes {
  return modelDefs[type] ?? modelDefs.robot;
}
