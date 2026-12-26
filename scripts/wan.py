#!/usr/bin/env python3
"""Make videos on the Video GPU started by the app. Standard library only.

    python3 scripts/wan.py --url URL submit "a prompt" [--image frame.png]
    python3 scripts/wan.py --url URL status VIDEO_ID
    python3 scripts/wan.py --url URL download VIDEO_ID [-o out.mp4]

URL is the API address shown in the app (or set WAN_URL). The token is read
from HF_TOKEN, else from the file written by `hf auth login`.
"""

import argparse
import json
import mimetypes
import os
import re
import shutil
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path

# The token is only ever sent to the Hugging Face Jobs proxy.
URL_PATTERN = re.compile(r"https://[A-Za-z0-9-]+\.hf\.jobs")


def read_token():
    token = os.environ.get("HF_TOKEN")
    if not token:
        home = Path(os.environ.get("HF_HOME", Path.home() / ".cache" / "huggingface"))
        path = home / "token"
        token = path.read_text().strip() if path.is_file() else ""
    if not token:
        sys.exit("No Hugging Face token: set HF_TOKEN or run `hf auth login`.")
    return token


def multipart(fields, files):
    boundary = uuid.uuid4().hex
    body = bytearray()
    for name, value in fields.items():
        body += (
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'
        ).encode()
    for name, path in files.items():
        kind = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        body += (
            f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; '
            f'filename="upload{path.suffix}"\r\nContent-Type: {kind}\r\n\r\n'
        ).encode()
        body += path.read_bytes() + b"\r\n"
    body += f"--{boundary}--\r\n".encode()
    return bytes(body), f"multipart/form-data; boundary={boundary}"


def call(url, data=None, content_type=None):
    request = urllib.request.Request(url, data=data)
    request.add_unredirected_header("Authorization", f"Bearer {read_token()}")
    if content_type:
        request.add_header("Content-Type", content_type)
    try:
        return urllib.request.urlopen(request, timeout=120)
    except urllib.error.HTTPError as err:
        sys.exit(f"HTTP {err.code}: {err.read().decode(errors='replace')}")
    except urllib.error.URLError as err:
        sys.exit(f"Could not connect: {err.reason}")


def main():
    parser = argparse.ArgumentParser(description="Make videos on the Video GPU.")
    parser.add_argument("--url", default=os.environ.get("WAN_URL"), help="API address")
    commands = parser.add_subparsers(dest="command", required=True)

    submit = commands.add_parser("submit", help="start a video")
    submit.add_argument("prompt")
    submit.add_argument("--image", type=Path, help="first frame (not tested with this model)")
    submit.add_argument("--size", default="832x480")
    submit.add_argument("--frames", type=int, default=33)
    submit.add_argument("--fps", type=int, default=24)
    submit.add_argument("--steps", type=int, default=30)
    submit.add_argument("--seed", type=int)

    commands.add_parser("status", help="check a video").add_argument("video_id")
    download = commands.add_parser("download", help="save a finished video")
    download.add_argument("video_id")
    download.add_argument("-o", "--output", type=Path)

    args = parser.parse_args()
    base = (args.url or "").rstrip("/")
    if not URL_PATTERN.fullmatch(base):
        sys.exit("Give --url (or WAN_URL) as https://<job>--8000.hf.jobs")
    if args.command != "submit" and not re.fullmatch(r"[A-Za-z0-9_-]+", args.video_id):
        sys.exit("That isn't a video id.")

    if args.command == "submit":
        fields = {
            "prompt": args.prompt,
            "size": args.size,
            "num_frames": args.frames,
            "fps": args.fps,
            "num_inference_steps": args.steps,
        }
        if args.seed is not None:
            fields["seed"] = args.seed
        files = {"input_reference": args.image} if args.image else {}
        data, content_type = multipart(fields, files)
        with call(f"{base}/v1/videos", data, content_type) as response:
            print(json.load(response)["id"])
    elif args.command == "status":
        with call(f"{base}/v1/videos/{args.video_id}") as response:
            print(json.dumps(json.load(response), indent=2))
    else:
        output = args.output or Path(f"{args.video_id}.mp4")
        with call(f"{base}/v1/videos/{args.video_id}/content") as response:
            with output.open("wb") as file:
                shutil.copyfileobj(response, file)
        print(output)


if __name__ == "__main__":
    main()
