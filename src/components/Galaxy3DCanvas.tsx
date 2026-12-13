import { useCallback, useEffect, useRef, useState } from 'react';
import ForceGraph3D, {
  type ForceGraphMethods,
  type LinkObject,
  type NodeObject,
} from 'react-force-graph-3d';
import {
  computeCameraFlyToPosition,
  type GalaxyLink,
  type GalaxyNode,
  type GalaxySceneData,
} from '../galaxy/index.ts';

function detectWebGlSupport(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    return Boolean(
      canvas.getContext('webgl2') ||
        canvas.getContext('webgl') ||
        canvas.getContext('experimental-webgl'),
    );
  } catch {
    return false;
  }
}

interface StoredNodeCoords {
  x?: number;
  y?: number;
  z?: number;
  vx?: number;
  vy?: number;
  vz?: number;
}

interface Galaxy3DCanvasProps {
  sceneData: GalaxySceneData;
  focusNodeId: string | null;
  flyTrigger: number;
  onSelectNode: (nodeId: string) => void;
}

function buildGraphDataFromScene(
  sceneData: GalaxySceneData,
  coordsById?: Map<string, StoredNodeCoords>,
): { nodes: Array<NodeObject<GalaxyNode>>; links: Array<LinkObject<GalaxyNode, GalaxyLink>> } {
  return {
    nodes: sceneData.nodes.map((node) => {
      const saved = coordsById?.get(node.id);
      return saved ? { ...node, ...saved } : { ...node };
    }),
    links: sceneData.links.map((link) => ({ ...link })),
  };
}

export default function Galaxy3DCanvas({
  sceneData,
  focusNodeId,
  flyTrigger,
  onSelectNode,
}: Galaxy3DCanvasProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const fgRef = useRef<
    | ForceGraphMethods<NodeObject<GalaxyNode>, LinkObject<GalaxyNode, GalaxyLink>>
    | undefined
  >(undefined);
  const coordsByIdRef = useRef<Map<string, StoredNodeCoords>>(new Map());
  const renderedSceneRef = useRef<GalaxySceneData>(sceneData);
  const pendingFlyToIdRef = useRef<string | null>(null);
  const [dimensions, setDimensions] = useState({ width: 640, height: 420 });
  const [webGlSupported] = useState(() => detectWebGlSupport());
  const [graphData, setGraphData] = useState(() => buildGraphDataFromScene(sceneData));
  const graphDataRef = useRef(graphData);

  const tryFlyToPending = useCallback(() => {
    const targetId = pendingFlyToIdRef.current;
    if (!targetId || !fgRef.current) return;
    const targetNode = graphDataRef.current.nodes.find((n) => n.id === targetId);
    if (!targetNode) return;
    if (
      typeof targetNode.x !== 'number' ||
      typeof targetNode.y !== 'number' ||
      typeof targetNode.z !== 'number' ||
      !Number.isFinite(targetNode.x) ||
      !Number.isFinite(targetNode.y) ||
      !Number.isFinite(targetNode.z)
    ) {
      // Wait for d3-force-3d tick/stop to populate simulated coordinates
      return;
    }

    pendingFlyToIdRef.current = null;
    const { position, lookAt } = computeCameraFlyToPosition(targetNode, 120);
    fgRef.current.cameraPosition(position, lookAt, 900);
  }, []);

  const snapshotNodeCoords = useCallback(() => {
    for (const node of graphDataRef.current.nodes) {
      if (
        typeof node.id === 'string' &&
        typeof node.x === 'number' &&
        typeof node.y === 'number' &&
        typeof node.z === 'number' &&
        Number.isFinite(node.x) &&
        Number.isFinite(node.y) &&
        Number.isFinite(node.z)
      ) {
        coordsByIdRef.current.set(node.id, {
          x: node.x,
          y: node.y,
          z: node.z,
          vx: node.vx,
          vy: node.vy,
          vz: node.vz,
        });
      }
    }
  }, []);

  const handleEngineStep = useCallback(() => {
    snapshotNodeCoords();
    tryFlyToPending();
  }, [snapshotNodeCoords, tryFlyToPending]);

  useEffect(() => {
    graphDataRef.current = graphData;
    tryFlyToPending();
  }, [graphData, tryFlyToPending]);

  useEffect(() => {
    if (renderedSceneRef.current === sceneData) return;

    const rafId = requestAnimationFrame(() => {
      snapshotNodeCoords();
      renderedSceneRef.current = sceneData;
      setGraphData(buildGraphDataFromScene(sceneData, coordsByIdRef.current));
    });

    return () => cancelAnimationFrame(rafId);
  }, [sceneData, snapshotNodeCoords]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) {
        setDimensions({
          width: Math.max(280, Math.floor(rect.width)),
          height: Math.max(340, Math.min(520, Math.floor(rect.width * 0.65))),
        });
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    pendingFlyToIdRef.current = focusNodeId;
    tryFlyToPending();
  }, [focusNodeId, flyTrigger, tryFlyToPending]);

  if (!webGlSupported) {
    return (
      <div className="galaxy-fallback" ref={containerRef}>
        <p className="card-description">
          WebGL is unavailable in this browser context. Showing {sceneData.nodes.length}{' '}
          graph nodes and {sceneData.links.length} links in summary mode below.
        </p>
      </div>
    );
  }

  return (
    <div className="galaxy-viewport" ref={containerRef}>
      <ForceGraph3D
        ref={fgRef}
        width={dimensions.width}
        height={dimensions.height}
        backgroundColor="#060913"
        showNavInfo={false}
        graphData={graphData}
        nodeId="id"
        nodeVal={(node) => (node as GalaxyNode).val}
        nodeColor={(node) => (node as GalaxyNode).color}
        nodeLabel={(node) => {
          const gNode = node as GalaxyNode;
          return `${gNode.title} [${gNode.horizon} · ${gNode.fogState}]`;
        }}
        linkColor={(link) => (link as GalaxyLink).color}
        linkDirectionalArrowLength={(link) =>
          (link as GalaxyLink).kind === 'sequential' ? 4 : 0
        }
        linkDirectionalArrowRelPos={1}
        linkDirectionalParticles={(link) => (link as GalaxyLink).directionalParticles}
        linkDirectionalParticleSpeed={0.006}
        onEngineTick={handleEngineStep}
        onEngineStop={handleEngineStep}
        onNodeClick={(node) => {
          const id = (node as GalaxyNode).id;
          onSelectNode(id);
        }}
      />
    </div>
  );
}
