import { useCallback, useRef } from "react";
import ReactFlow, {
  Background,
  Controls,
  ReactFlowProvider,
  addEdge,
  useReactFlow,
} from "reactflow";
import type { Connection, Edge, Node, OnEdgesChange, OnNodesChange } from "reactflow";
import { nodeTypes } from "./nodes";
import { NODE_KIND_BY_TYPE, defaultConfigFor } from "./palette";
import { canConnect } from "./connectionRules";

interface Props {
  nodes: Node[];
  edges: Edge[];
  onNodesChange: OnNodesChange;
  onEdgesChange: OnEdgesChange;
  setNodes: React.Dispatch<React.SetStateAction<Node[]>>;
  setEdges: React.Dispatch<React.SetStateAction<Edge[]>>;
  onSelectNode: (id: string | null) => void;
}

let idCounter = 1;
function nextNodeId(type: string): string {
  return `${type}-${Date.now()}-${idCounter++}`;
}

function Canvas(props: Props) {
  const { nodes, edges, onNodesChange, onEdgesChange, setNodes, setEdges, onSelectNode } = props;
  const wrapper = useRef<HTMLDivElement>(null);
  const rf = useReactFlow();

  const isValidConnection = useCallback(
    (c: Connection) => canConnect(c, rf.getNodes(), rf.getEdges()),
    [rf]
  );

  const onConnect = useCallback(
    (c: Connection) => {
      if (!canConnect(c, rf.getNodes(), rf.getEdges())) return;
      setEdges((eds) => addEdge({ ...c, id: `e-${Date.now()}` }, eds));
    },
    [rf, setEdges]
  );

  const onDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      const type = e.dataTransfer.getData("application/reactflow");
      if (!type || !NODE_KIND_BY_TYPE[type]) return;
      const position = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const kind = NODE_KIND_BY_TYPE[type];
      const node: Node = {
        id: nextNodeId(type),
        type,
        position,
        data: { label: kind.label, config: defaultConfigFor(type) },
      };
      setNodes((nds) => nds.concat(node));
    },
    [rf, setNodes]
  );

  return (
    <div className="canvas-wrap" ref={wrapper} style={{ width: "100%", height: "100%" }}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        isValidConnection={isValidConnection}
        onDrop={onDrop}
        onDragOver={onDragOver}
        onNodeClick={(_, node) => onSelectNode(node.id)}
        onPaneClick={() => onSelectNode(null)}
        fitView
        fitViewOptions={{ padding: 0.35, maxZoom: 0.75 }}
        defaultViewport={{ x: 0, y: 0, zoom: 0.75 }}
        connectionRadius={36}
        proOptions={{ hideAttribution: true }}
      >
        <Background color="#2a2a2a" gap={18} />
        <Controls />
      </ReactFlow>
    </div>
  );
}

export function FlowCanvas(props: Props) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}
