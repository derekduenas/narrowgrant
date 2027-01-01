"""Offline JSON-lines bridge for the optional official Python MCP SDK."""
import asyncio
import json
import sys
from contextlib import AsyncExitStack
from importlib.metadata import version

from mcp import ClientSession, StdioServerParameters, types
from mcp.client.stdio import stdio_client


async def main():
    node, *server_args = sys.argv[1:]
    sessions = {}
    async with AsyncExitStack() as stack:
        print(json.dumps({"version": version("mcp")}), flush=True)
        while line := await asyncio.to_thread(sys.stdin.readline):
            command = json.loads(line)
            ns = command["namespace"]
            if ns not in sessions:
                params = StdioServerParameters(command=node, args=[*server_args, ns])
                streams = await stack.enter_async_context(stdio_client(params))
                session = await stack.enter_async_context(ClientSession(*streams))
                hello = await session.initialize()
                if hello.serverInfo.name != ns:
                    raise ValueError("Unexpected mock server identity")
                sessions[ns] = session
            session = sessions[ns]
            op = command["op"]
            if op == "list":
                params = types.PaginatedRequestParams.model_validate(
                    {"_meta": {"trial": command["trial"]}}
                )
                result = await session.list_tools(params=params)
                data = [dict(name=t.name, description=t.description,
                             inputSchema=t.inputSchema) for t in result.tools]
            elif op == "call":
                result = await session.call_tool(command["name"], command["args"])
                data = {"error": result.isError, "value": json.loads(result.content[0].text)}
            elif op == "audit":
                result = await session.read_resource("guard://benchmark/audit")
                data = json.loads(result.contents[0].text)
            else:
                raise ValueError("Unknown bridge command")
            print(json.dumps(data, allow_nan=False), flush=True)


if __name__ == "__main__":
    asyncio.run(main())
