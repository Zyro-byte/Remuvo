"""Small stand-in segmentation model (input_image -> logits), for testing the engine without the real weights."""
import sys, numpy as np, onnx
from onnx import helper, TensorProto, numpy_helper

side, channels, depth, out = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
rng = np.random.default_rng(0)
nodes, weights, last, c_in = [], [], "input_image", 3
for i in range(depth + 1):
    c_out = 1 if i == depth else channels
    w = (rng.standard_normal((c_out, c_in, 3, 3)) / np.sqrt(9 * c_in)).astype(np.float32)
    weights.append(numpy_helper.from_array(w, f"w{i}"))
    name = "logits" if i == depth else f"c{i}"
    nodes.append(helper.make_node("Conv", [last, f"w{i}"], [name], pads=[1, 1, 1, 1]))
    if i < depth:
        nodes.append(helper.make_node("Relu", [name], [f"r{i}"]))
        last, c_in = f"r{i}", c_out
graph = helper.make_graph(nodes, "g",
    [helper.make_tensor_value_info("input_image", TensorProto.FLOAT, [1, 3, side, side])],
    [helper.make_tensor_value_info("logits", TensorProto.FLOAT, [1, 1, side, side])], weights)
model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 17)])
model.ir_version = 9
onnx.save(model, out)
