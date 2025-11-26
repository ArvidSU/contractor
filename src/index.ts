import { ContractorServer } from "./server";

const server = new ContractorServer();
server.start().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
});
