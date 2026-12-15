import socket

from shop.math import add


def test_adds():
    assert add(2, 3) == 5


def test_needs_the_network():
    socket.create_connection(("example.com", 80), timeout=2)
