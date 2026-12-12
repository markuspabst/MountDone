"""Entry point: `python -m mountdone`."""

import logging

import uvicorn

from mountdone.app import create_app
from mountdone.config import load_config


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    config = load_config()
    uvicorn.run(
        create_app(config),
        host=config.host,
        port=config.port,
        proxy_headers=config.trust_proxy,
        forwarded_allow_ips="*" if config.trust_proxy else None,
    )


if __name__ == "__main__":
    main()
