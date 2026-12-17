const fs = require("node:fs");
const path = require("node:path");

// Two independent roots intentionally share a relative filename. The HTTP
// request has one matching declaration, but no deployment information.
exports.create = function (at) {
    const put = (file, contents) => {
        const name = at(file);
        fs.mkdirSync(path.dirname(name), { recursive: true });
        fs.writeFileSync(name, contents);
    };
    const json = (file, value) => put(file, JSON.stringify(value, null, 2));
    json("map.code-workspace", {
        folders: [{ name: "Portal", path: "workspace" }, { name: "Services", path: "services" }]
    });
    json("workspace/.owlr/project.json", {
        version: 1,
        assisted: { version: 1, components: [], httpClients: [] },
        components: [{ path: "lib", kind: "frontend", name: "Customer portal", entryPoints: ["lib/main.dart"] }]
    });
    put("workspace/pubspec.yaml", "name: portal\ndependencies:\n  flutter:\n    sdk: flutter\n");
    put("workspace/lib/main.dart", "import 'catalog/items.dart';\nvoid main() { loadItems(); }\n");
    put("workspace/lib/catalog/items.dart", "import 'package:http/http.dart' as http;\n" +
        "import '../models/item.dart';\nvoid loadItems() async {\n  await http.get(Uri.parse('/items'));\n}\n");
    put("workspace/lib/models/item.dart", "class Item {}\n");
    put("workspace/lib/models/item.g.dart", "// Generated\n");
    put("workspace/docs/guide.md", "# Portal\n");
    for (let i = 0; i < 75; i++) put("workspace/lib/views/catalog/view_" + i + ".dart", "class View" + i + " {}\n");
    json("services/.vscode/settings.json", { "owlr.structureSnapshots": true });
    json("services/.owlr/project.json", {
        version: 1,
        assisted: { version: 1, components: [], httpClients: [],
            registrations: [{ kind: "websocket", file: "api/routes/items.py", name: "live" }] },
        components: [{ path: "api", name: "Catalog API", kind: "backend", entryPoints: ["api/main.py"] },
            { path: "mobile/app", name: "app", kind: "frontend" },
            { path: "admin/app", name: "app", kind: "frontend" },
            { path: "infra", name: "Deployments", kind: "infrastructure" }]
    });
    put("services/lib/main.dart", "void main() { print('Local client'); }\n");
    put("services/api/Dockerfile", "FROM python:3\nEXPOSE 8080\n");
    put("services/compose.yaml", "services:\n  server:\n    build: ./api\n    ports: ['8080:8080']\n");
    put("services/api/pyproject.toml", '[project]\nname = "catalog"\n');
    put("services/api/main.py", "from fastapi import FastAPI\nfrom .routes import items\napp = FastAPI()\napp.include_router(items.router)\n");
    put("services/api/routes/items.py", "from fastapi import APIRouter\nfrom ..services.orders import fetch\n" +
        "from ..auth import authorize\nrouter = APIRouter()\n@router.get('/items')\nasync def items():\n    authorize()\n    return await fetch()\n" +
        "def live(channel): return router.websocket(channel)\n" +
        "@live('/items')\nasync def updates(socket):\n    await socket.accept()\n");
    put("services/api/auth.py", "def authorize(): pass\n");
    put("services/api/services/orders.py", "from ..catalog import list_items\nasync def fetch(): return await list_items()\n");
    put("services/api/workers/sync.py", "from ..services.orders import fetch\nfrom ..storage import store\n");
    put("services/api/tests/test_orders.py", "from ..services.orders import fetch\nfrom ..models import Item\nfrom ..auth import authorize\n");
    put("services/api/storage.py", "import redis\nstore = redis.Redis()\n");
    put("services/api/models.py", "from beanie import Document, Indexed\nfrom pydantic import BaseModel, Field\n" +
        "class Price(BaseModel):\n    amount: float = Field(ge=0)\n    currency: str\n" +
        "class Item(Document):\n    sku: Indexed(str, unique=True)\n    price: Price\n    title: str\n" +
        "    class Settings:\n        name = 'items'\n");
    put("services/api/catalog.py", "from .models import Item\nasync def list_items():\n    return await Item.find_all().to_list()\n");
    put("services/admin/app/package.json", '{"dependencies":{"react":"*"}}');
    put("services/admin/app/main.ts", "client({url: '/items', method: 'GET'});\n");
    put("services/mobile/app/pubspec.yaml", "name: catalog\ndependencies:\n  flutter:\n    sdk: flutter\n");
    put("services/mobile/app/main.dart", "import 'lib/screens/catalog.dart';\nvoid main() { showCatalog(); }\n");
    put("services/mobile/app/lib/screens/catalog.dart", "import '../state/cart.dart';\nimport '../widgets/header.dart';\nvoid showCatalog() {}\n");
    put("services/mobile/app/lib/widgets/header.dart", "class Header {}\n");
    put("services/mobile/app/lib/state/cart.dart", "import '../network/client.dart';\nimport '../models/product.dart';\n");
    put("services/mobile/app/lib/models/product.dart", "class Product {}\n");
    put("services/mobile/app/lib/network/client.dart", "client.request(apiUrl: '/items', callType: Verb.GET);\n");
    put("services/mobile/app/test/cart_test.dart", "import '../lib/state/cart.dart';\n");
    put("services/mobile/app/android/app/build.gradle", "// Android\n");
    put("services/infra/deployment.yaml", "apiVersion: apps/v1\nkind: Deployment\n");
    put("services/workflows/checkout.bpmn", "<definitions />\n");
    return at("map.code-workspace");
};
