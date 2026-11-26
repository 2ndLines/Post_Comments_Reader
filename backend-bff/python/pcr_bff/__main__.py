import os

import uvicorn


def main() -> None:
    uvicorn.run(
        "pcr_bff.app:create_app",
        factory=True,
        host=os.environ.get("PCR_BFF_HOST", "127.0.0.1"),
        port=int(os.environ.get("PCR_BFF_PORT", "8787")),
        access_log=False,
        proxy_headers=False,
        workers=1,
    )


if __name__ == "__main__":
    main()
